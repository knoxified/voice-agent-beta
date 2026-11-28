// Tells the dashboard Worker (service binding, no public URL) that a call just ended,
// so OmniPulse can text the caller. All rules (paid plan, automation on, opt-outs,
// credits, which number to send from) live in the dashboard. Never throws, never
// holds up the end of a call for more than a few seconds.

async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function notifyPostCallSms(env, { userId, callId, callerNumber, outcome, followUp, name }) {
  if (!env.DASHBOARD || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  if (!userId || !callId || !callerNumber) return;
  try {
    const token = await sha256Hex(`${env.SUPABASE_SERVICE_ROLE_KEY}:post-call-sms`);
    const req = env.DASHBOARD.fetch('https://dashboard.internal/api/internal/post-call-sms', {
      method: 'POST',
      headers: { 'x-cron-token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, call_id: callId, caller_number: callerNumber, outcome, follow_up: !!followUp, name: name || null }),
    });
    const res = await Promise.race([req, new Promise((resolve) => setTimeout(() => resolve(null), 6000))]);
    if (res && res.ok) {
      const out = await res.json().catch(() => ({}));
      console.log(`[PostCallSms] ${callId}: ${out.sent ? 'sent' : `skipped (${out.skipped || 'unknown'})`}`);
    } else if (res) {
      console.warn(`[PostCallSms] dashboard responded ${res.status}`);
    }
  } catch (err) {
    console.error('[PostCallSms] failed:', err.message);
  }
}
