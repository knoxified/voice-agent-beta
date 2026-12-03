// Plan expiry: once an hour, ask the dashboard to move paid accounts whose billing period ended more
// than the grace period ago to Trial Package. All rules live in the dashboard.
async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function kickPlanExpiry(env) {
  if (!env.DASHBOARD || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  try {
    const token = await sha256Hex(`${env.SUPABASE_SERVICE_ROLE_KEY}:planexpiry`);
    const res = await env.DASHBOARD.fetch('https://dashboard.internal/api/internal/plan-expiry', {
      method: 'POST', headers: { 'x-cron-token': token, 'Content-Type': 'application/json' }, body: '{}',
    });
    if (!res.ok) { console.error(`[PlanExpiry] dashboard responded ${res.status}`); return; }
    const out = await res.json();
    if (out.expired) console.log(`[PlanExpiry] moved ${out.expired} account(s) to Trial Package`);
  } catch (err) {
    console.error('[PlanExpiry] failed:', err.message);
  }
}
