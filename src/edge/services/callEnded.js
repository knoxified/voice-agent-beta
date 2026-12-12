// Tells the dashboard a call just ended, so MemoMind and TaskGen can write the memo and tasks now
// instead of waiting for the hourly sweep. Best effort: the sweep still catches anything this misses.
async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function notifyCallEnded(env, userId, callId) {
  if (!env.DASHBOARD || !env.SUPABASE_SERVICE_ROLE_KEY || !userId || !callId) return;
  try {
    const token = await sha256Hex(`${env.SUPABASE_SERVICE_ROLE_KEY}:callended`);
    const req = env.DASHBOARD.fetch('https://dashboard.internal/api/internal/call-ended', {
      method: 'POST',
      headers: { 'x-cron-token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, call_id: callId }),
    });
    const res = await Promise.race([req, new Promise((resolve) => setTimeout(() => resolve(null), 25000))]);
    if (res && !res.ok) console.error(`[CallEnded] dashboard responded ${res.status}`);
  } catch (err) {
    console.error('[CallEnded] failed:', err.message);
  }
}
