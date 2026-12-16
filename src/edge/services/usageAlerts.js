// Usage warnings: every cron tick, email customers who crossed 80% / 95% of their voice minutes or
// automation credits. The database trigger (check_usage_alerts) only records the crossing in
// usage_alerts; this sends it from the platform sender (Brevo), so it works even when the customer
// has not connected a mailbox. One email per customer per run, covering the highest threshold per
// kind. Alerts older than 48h are marked done without sending so a late backlog never spams.

const BREVO_API = 'https://api.brevo.com/v3/smtp/email';
const STALE_MS = 48 * 3600 * 1000;
const BILLING_URL = 'https://dashboard.knoxified.org/billing';

function sbHeaders(env, extra = {}) {
  return { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, ...extra };
}

const fmt = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 });

// Highest threshold per kind, minutes first (minutes are what customers actually run out of).
function summarize(alerts) {
  const top = {};
  for (const a of alerts) if (!top[a.kind] || a.threshold > top[a.kind].threshold) top[a.kind] = a;
  return ['voice_minutes', 'credits'].filter((k) => top[k]).map((k) => top[k]);
}

export function buildUsageAlertEmail(alerts, isPaid) {
  const items = summarize(alerts);
  const worst = Math.max(...items.map((a) => a.threshold));
  const label = (a) => (a.kind === 'voice_minutes' ? 'Voice minutes' : 'Automation credits');
  const unit = (a) => (a.kind === 'voice_minutes' ? 'min' : 'credits');
  const first = items[0];
  const subject = worst >= 95
    ? `You're almost out of ${first.kind === 'voice_minutes' ? 'voice minutes' : 'automation credits'} (${first.threshold}% used)`
    : `You've used ${first.threshold}% of your ${first.kind === 'voice_minutes' ? 'voice minutes' : 'automation credits'}`;

  const rows = items.map((a) => `<tr><td style="padding:10px 0;border-bottom:1px solid #e2e8f0;font-size:15px;"><strong>${label(a)}</strong></td>`
    + `<td style="padding:10px 0;border-bottom:1px solid #e2e8f0;font-size:15px;text-align:right;color:${a.threshold >= 95 ? '#dc2626' : '#d97706'};">`
    + `${a.threshold}% used &middot; ${fmt(a.used)} of ${fmt(a.limit_value)} ${unit(a)}</td></tr>`).join('');

  const consequence = items.some((a) => a.kind === 'voice_minutes')
    ? 'When your voice minutes run out, your agent can\'t take calls until your allowance refreshes at the start of your next billing cycle'
    : 'When your credits run out, automations pause until your allowance refreshes at the start of your next billing cycle';
  const action = isPaid ? ' or you move to a higher plan.' : ' or you upgrade to a paid plan.';

  const htmlContent = `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;color:#0f172a;max-width:520px;margin:0 auto;padding:24px;">
<h2 style="margin:0 0 12px;">${worst >= 95 ? 'You\'re almost at your limit' : 'Heads up on your usage'}</h2>
<p style="font-size:15px;line-height:1.6;">Here's where your current billing cycle stands:</p>
<table width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 16px;">${rows}</table>
<p style="font-size:15px;line-height:1.6;">${consequence}${action}</p>
<p style="margin:24px 0;"><a href="${BILLING_URL}" style="background:#0ea5e9;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold;font-size:15px;">View usage &amp; plans</a></p>
<p style="font-size:13px;color:#94a3b8;margin-top:28px;">Knoxified &middot; AI Voice Agents</p></body></html>`;
  return { subject, htmlContent };
}

async function sendEmail(env, toEmail, { subject, htmlContent }) {
  const res = await fetch(BREVO_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'api-key': env.BREVO_API_KEY },
    body: JSON.stringify({
      sender: { email: env.BREVO_SENDER_EMAIL || 'no-reply@mail.knoxified.org', name: env.BREVO_SENDER_NAME || 'Knoxified' },
      to: [{ email: toEmail }], subject, htmlContent,
    }),
  });
  if (!res.ok) throw new Error(`Brevo send failed (${res.status})`);
}

async function markEmailed(env, ids) {
  if (!ids.length) return;
  await fetch(`${env.SUPABASE_URL}/rest/v1/usage_alerts?id=in.(${ids.join(',')})`, {
    method: 'PATCH',
    headers: sbHeaders(env, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
    body: JSON.stringify({ emailed_at: new Date().toISOString() }),
  });
}

export async function kickUsageAlerts(env, now = Date.now()) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.BREVO_API_KEY) return;
  try {
    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/usage_alerts?emailed_at=is.null&select=id,user_id,kind,threshold,used,limit_value,created_at&order=created_at.asc&limit=100`,
      { headers: sbHeaders(env) });
    if (!res.ok) return;
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return; // idle: one tiny query

    const byUser = new Map();
    for (const r of rows) { if (!byUser.has(r.user_id)) byUser.set(r.user_id, []); byUser.get(r.user_id).push(r); }

    for (const [userId, alerts] of byUser) {
      try {
        const ids = alerts.map((a) => a.id);
        const fresh = alerts.filter((a) => now - new Date(a.created_at).getTime() < STALE_MS);
        if (fresh.length === 0) { await markEmailed(env, ids); continue; }

        const ur = await fetch(`${env.SUPABASE_URL}/rest/v1/users?id=eq.${userId}&select=email,plans(price)`, { headers: sbHeaders(env) });
        const u = ur.ok ? (await ur.json())?.[0] : null;
        if (!u?.email) { await markEmailed(env, ids); continue; } // nobody to tell
        const plan = Array.isArray(u.plans) ? u.plans[0] : u.plans;
        const isPaid = Number(plan?.price) > 0;

        await sendEmail(env, u.email, buildUsageAlertEmail(fresh, isPaid));
        await markEmailed(env, ids);
        console.log(`[UsageAlerts] emailed user ${userId} (${fresh.map((a) => `${a.kind}:${a.threshold}`).join(', ')})`);
      } catch (err) {
        console.error(`[UsageAlerts] user ${userId} failed, will retry:`, err.message);
      }
    }
  } catch (err) {
    console.error('[UsageAlerts] failed:', err.message);
  }
}
