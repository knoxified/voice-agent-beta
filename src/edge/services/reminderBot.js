// ReminderBot + RecallBot: every cron tick, ask the dashboard to send the 24h / 1h appointment reminders and
// the lapsed-client recalls that are due. All rules live in the dashboard; this only pokes it.
async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function kickReminderBot(env) {
  if (!env.DASHBOARD || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  try {
    const token = await sha256Hex(`${env.SUPABASE_SERVICE_ROLE_KEY}:reminderbot`);
    const res = await env.DASHBOARD.fetch('https://dashboard.internal/api/internal/reminderbot-due', {
      method: 'POST',
      headers: { 'x-cron-token': token, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) { console.error(`[ReminderBot] dashboard responded ${res.status}`); return; }
    const out = await res.json();
    const sent = (out.reminders?.sent || 0) + (out.recalls?.sent || 0);
    if (sent) console.log(`[ReminderBot] sent ${out.reminders?.sent || 0} reminder(s), ${out.recalls?.sent || 0} recall(s)`);
  } catch (err) {
    console.error('[ReminderBot] failed:', err.message);
  }
}
