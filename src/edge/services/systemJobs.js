// Once an hour, ask the dashboard to run its background automations (PulsePay, StockSentinel, MemoMind, TaskGen).
// All the rules live in the dashboard; this only pokes it.
async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function kickSystemJobs(env) {
  if (!env.DASHBOARD || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  try {
    const token = await sha256Hex(`${env.SUPABASE_SERVICE_ROLE_KEY}:systemdue`);
    const res = await env.DASHBOARD.fetch('https://dashboard.internal/api/internal/system-due', {
      method: 'POST',
      headers: { 'x-cron-token': token, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) { console.error(`[SystemJobs] dashboard responded ${res.status}`); return; }
    const out = await res.json();
    console.log(`[SystemJobs] pulsepay sent ${out.pulsepay?.sent ?? 0}, stock alerts ${out.stock?.alerts ?? 0}, memos ${out.insights?.memos ?? 0}, tasks ${out.insights?.tasks ?? 0}`);
  } catch (err) {
    console.error('[SystemJobs] failed:', err.message);
  }
}
