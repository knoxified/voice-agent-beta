import { createClient } from '@supabase/supabase-js';

// RouteMaster: lets the agent plan the best driving order for several stops during a call.
// All rules (paid plan, automation on, credits, per-call cap, geocoding, routing) live in the
// dashboard. This file only (1) tells the call whether to offer the tool and (2) forwards it.

const MAX_PER_CALL = 2;

async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// True only when the account has RouteMaster switched on. Any failure means "not offered".
export async function getRouteMasterEnabled(env, userId) {
  if (!userId || !env.DASHBOARD) return false;
  try {
    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    const { data: cat } = await supabase.from('automation_catalog').select('id').eq('key', 'route_plan').eq('is_active', true).maybeSingle();
    if (!cat?.id) return false;
    const { data: ua } = await supabase.from('user_automations').select('is_enabled').eq('user_id', userId).eq('automation_id', cat.id).maybeSingle();
    return !!ua?.is_enabled;
  } catch (err) {
    console.error('[RouteMaster] enabled check failed:', err.message);
    return false;
  }
}

export const ROUTE_TOOL = {
  type: 'function',
  function: {
    name: 'plan_route',
    description:
      'Plan the best driving order for several stops. Use ONLY when the caller wants a route, an order of visits, or a delivery or service run across 1 to 8 addresses. First ask where the route starts (if they say "from the office" or give no start, leave start_address empty and the business base address is used), then ask for each stop address. Read the addresses back and get a yes before calling. Ask once whether the route should return to the start. Never read web links aloud.',
    parameters: {
      type: 'object',
      properties: {
        start_address: { type: 'string', description: 'Where the route starts, as the caller said it. Empty to use the business base address.' },
        stops: { type: 'array', items: { type: 'string' }, description: 'The stop addresses the caller confirmed, one per entry, with city when known.' },
        return_to_start: { type: 'boolean', description: 'True only if the caller wants to come back to the start.' },
        priority: { type: 'string', enum: ['Standard', 'Express', 'Overnight'], description: 'Only if the caller said how urgent it is. Default Standard.' },
      },
      required: ['stops'],
    },
  },
};

export async function runPlanRoute(session, args) {
  session.routeCalls = (session.routeCalls || 0) + 1;
  if (session.routeCalls > MAX_PER_CALL) {
    return { ok: false, error: 'call_limit', instruction: 'Say you have already planned routes for this call and the team can plan more later. Do not call this tool again.' };
  }
  const stops = (Array.isArray(args.stops) ? args.stops : []).map((s) => String(s || '').trim()).filter(Boolean).slice(0, 8);
  if (!stops.length) return { ok: false, error: 'no_stops', instruction: 'Ask the caller for the stop addresses first.' };
  if (!session.env?.DASHBOARD || !session.env?.SUPABASE_SERVICE_ROLE_KEY) {
    return { ok: false, error: 'service_unavailable', instruction: 'Say you cannot plan the route right now.' };
  }
  try {
    const token = await sha256Hex(`${session.env.SUPABASE_SERVICE_ROLE_KEY}:routemaster`);
    const req = session.env.DASHBOARD.fetch('https://dashboard.internal/api/internal/routemaster', {
      method: 'POST',
      headers: { 'x-cron-token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        user_id: session.userId, call_id: session.callId || null,
        start_address: String(args.start_address || '').trim() || null,
        stops, return_to_start: !!args.return_to_start, priority: args.priority || 'Standard',
      }),
    });
    const res = await Promise.race([req, new Promise((resolve) => setTimeout(() => resolve(null), 25000))]);
    if (!res || !res.ok) return { ok: false, error: 'service_unavailable', instruction: 'Say you could not plan the route right now and offer to have the team follow up.' };
    const out = await res.json();
    if (out.ok) {
      const warn = (out.warnings || []).length ? ` Also mention: ${out.warnings.join(' ')} Ask if the address is right.` : '';
      return {
        ok: true,
        order: out.stops.map((s, i) => ({ stop: i + 1, address: s.label, minutes_from_previous: Math.max(1, Math.round(s.leg_duration_s / 60)) })),
        total_minutes: Math.max(1, Math.round(out.total_duration_s / 60)),
        total_km: Math.round(out.total_distance_m / 100) / 10,
        instruction: `Read the order back in plain words: each stop in order with about how many minutes it is from the previous one, then the total driving time. Say these are typical driving times without live traffic. Do not read any link. Say the route is saved for the team.${warn}`,
      };
    }
    // Caller-fixable problems: let the agent ask again instead of apologising.
    if (out.error === 'address_not_found') {
      return { ok: false, error: out.error, failed: out.failed || [], instruction: `Say you could not find ${(out.failed || []).join(' and ') || 'one of the addresses'}. Ask the caller to repeat it with the city (or the zip code), then call plan_route again with all the stops.` };
    }
    if (out.error === 'need_start') return { ok: false, error: out.error, instruction: 'Ask where the route should start, then call plan_route again.' };
    if (out.error === 'too_many_stops') return { ok: false, error: out.error, instruction: 'Say you can plan up to eight stops at a time and ask which ones to include.' };
    // Everything else (plan, credits, switched off): not the caller's problem.
    return { ok: false, error: out.error || 'unavailable', instruction: 'Say you cannot plan the route right now. Offer to have the team follow up, and use take_message if they agree.' };
  } catch (err) {
    console.error('[RouteMaster] failed:', err.message);
    return { ok: false, error: 'service_unavailable', instruction: 'Say you could not plan the route right now and offer to have the team follow up.' };
  }
}
