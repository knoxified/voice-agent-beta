// ProofPulse: every cron tick, ask the dashboard to send review requests that are due
// (appointments that ended N days ago). All rules live in the dashboard; this only pokes it.
async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function kickProofPulse(env) {
  if (!env.DASHBOARD || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  try {
    const token = await sha256Hex(`${env.SUPABASE_SERVICE_ROLE_KEY}:proofpulse`);
    const res = await env.DASHBOARD.fetch('https://dashboard.internal/api/internal/proofpulse-due', {
      method: 'POST',
      headers: { 'x-cron-token': token, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) { console.error(`[ProofPulse] dashboard responded ${res.status}`); return; }
    const out = await res.json();
    if (out.sent) console.log(`[ProofPulse] sent ${out.sent} review request(s)`);
  } catch (err) {
    console.error('[ProofPulse] failed:', err.message);
  }
}
