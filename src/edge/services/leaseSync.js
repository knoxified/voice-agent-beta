// LeaseSync: once an hour, ask the dashboard to send the lease-expiry messages that are due.
// All rules (days, wording, quiet hours, credits) live in the dashboard; this only pokes it.
async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function kickLeaseSync(env) {
  if (!env.DASHBOARD || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  try {
    const token = await sha256Hex(`${env.SUPABASE_SERVICE_ROLE_KEY}:leasesync`);
    const res = await env.DASHBOARD.fetch('https://dashboard.internal/api/internal/leasesync-due', {
      method: 'POST',
      headers: { 'x-cron-token': token, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) { console.error(`[LeaseSync] dashboard responded ${res.status}`); return; }
    const out = await res.json();
    if (out.sent) console.log(`[LeaseSync] sent ${out.sent} lease message(s)`);
  } catch (err) {
    console.error('[LeaseSync] failed:', err.message);
  }
}
