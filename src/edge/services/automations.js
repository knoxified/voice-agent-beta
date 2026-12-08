import { createClient } from '@supabase/supabase-js';

// Automation registry.
//
// System automations (CaseSync, MaintainBot, EstiMate, StatuSync, ...) live in the dashboard. The voice agent
// does NOT carry a tool per automation. Instead, each automation is described once, here, as data:
//   - triggers:  words from the caller that mean "this automation is relevant" (plain code, zero prompt cost)
//   - hint:      the detailed instruction and examples, added to the prompt ONLY while the automation is engaged
//   - tool:      the one function the model may call, offered ONLY while the automation is engaged
//   - endpoint:  the dashboard route that does the real work (/api/internal/<endpoint>)
// An automation is only live on a call when the account has it switched on (a system turns its automations on).
// Contract with the dashboard: POST { user_id, call_id, caller_number, phone, ...args } with header
// x-cron-token = sha256(SERVICE_ROLE_KEY + ':' + endpoint). Reply: { ok, say } or { ok:false, skipped, say? }.
// `say` is the instruction for what to tell the caller, the model follows it.

const ENGAGE_TURNS = 8; // how many caller turns an automation stays engaged after its last trigger
const MAX_TRIES = 5; // hard cap on tool calls per automation per call, including failures

const REGISTRY = [
  {
    key: 'casesync',
    catalogKey: 'casesync',
    endpoint: 'casesync',
    tool: 'submit_casesync',
    maxPerCall: 1,
    triggers: [
      /\b(lawyer|attorney|solicitor|legal (advice|help|matter|issue|problem|case|action)|lawsuit|sue|sued|suing|my case|arrested|in custody|bail|divorce|custody of|child support|injur(y|ed)|car (accident|crash)|accident|settlement|immigration|visa|deport\w*|eviction notice|wrongful|malpractice|dui|dwi|charged with|restraining order|served (with )?(papers|a summons)|summons|subpoena|will and estate|probate|consultation)\b/i,
    ],
    filler: ['Let me get that noted down.', 'One moment while I record that.', 'Give me a second to file this.'],
    hint:
      'Legal intake is open: the caller seems to need a lawyer. Act like a calm, discreet legal intake coordinator. Ask ONE question at a time, in this order, skipping anything they already told you: ' +
      '(1) their name; (2) what happened, in their own words; (3) roughly when it happened, or any deadline or court date; (4) the best phone number: if you already have the number they are calling from, just confirm it. ' +
      'Then call submit_casesync ONCE with what you gathered. Never give legal advice, an opinion on their chances, or any promise the firm will take the matter. ' +
      'If they are frightened or in crisis (arrested, in custody, served papers), stay steady, say the team treats this as urgent, and still collect the basics. ' +
      'Example: caller "I got hurt in a car accident last week." You: "I am sorry to hear that. Can I take your name first?" Then: "Thank you. In your own words, what happened?" Then: "And is this the best number to reach you on?" Then submit. ' +
      'After the tool answers, say exactly what its instruction says and nothing more.',
    description:
      'Record a legal inquiry for the firm after you have the caller\'s name and a clear description of what happened. Call it once per call, only when the caller is describing a legal matter.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The caller\'s name as they said it.' },
        phone: { type: 'string', description: 'Best number to reach them. Omit if they are happy with the number they called from.' },
        email: { type: 'string', description: 'Only if the caller offered an email.' },
        case_type: {
          type: 'string',
          enum: ['Personal injury', 'Family law', 'Criminal defense', 'Immigration', 'Employment', 'Real estate', 'Business / corporate', 'Estate / wills', 'Other'],
          description: 'Your best match for the kind of matter.',
        },
        summary: { type: 'string', description: 'What happened, in the caller\'s own words, 1 to 4 sentences, with names, places and dates they gave.' },
        incident_date: { type: 'string', description: 'When it happened or any deadline/court date, as they said it.' },
        urgency: { type: 'string', enum: ['normal', 'high'], description: 'high only for arrest, custody, a court date or deadline within days, or immediate danger.' },
      },
      required: ['summary'],
    },
  },
  {
    key: 'maintainbot',
    catalogKey: 'maintainbot',
    endpoint: 'maintainbot',
    tool: 'submit_maintainbot',
    maxPerCall: 3,
    triggers: [
      /\b(leak(s|ing|y)?|broken|not working|doesn'?t work|stopped working|clogged|blocked|flood(ed|ing)?|no (heat|hot water|water|power|electricity|ac|air ?con\w*)|burst|pipe|toilet|sink|faucet|tap|drain|heater|furnace|boiler|air ?condition\w*|outlet|sparks?|gas smell|smell(s)? (of )?gas|mold|mould|pests?|roach(es)?|mice|rats?|locked out|lockout|lost (my )?key|window|door (won'?t|will not|is broken|is stuck)|repair|maintenance)\b/i,
    ],
    filler: ['Let me log that request.', 'One moment while I put that in.', 'Give me a second to record that.'],
    hint:
      'A maintenance request is open. Ask ONE question at a time, skipping what you already know: (1) the property address and unit number; (2) their name; (3) what is wrong and since when, and whether it is getting worse; ' +
      '(4) if nobody will be home, whether maintenance may enter. Confirm the number they are calling from instead of asking for a new one. Then call submit_maintainbot ONCE per problem. ' +
      'Emergencies are gas smell, fire or smoke, active flooding or a burst pipe, sparks or burning smell, no heat in cold weather, a lockout, a broken entry door. For these say plainly that you are flagging it as urgent for the on-call team right now. ' +
      'For a gas smell or fire, tell them first to get everyone out and call emergency services, then log it. Never promise a repair time or a visit window, and never discuss other tenants. ' +
      'Example: caller "The kitchen sink is leaking under the cabinet." You: "I am sorry about that. What is the address and unit?" Then: "And your name?" Then: "Is it a slow drip or running water?" Then: "If we send someone while you are out, is it okay for them to enter?" Then submit. ' +
      'After the tool answers, say exactly what its instruction says.',
    description: 'Log a maintenance or repair request for a property after you have the address or unit and a clear description of the problem.',
    parameters: {
      type: 'object',
      properties: {
        property: { type: 'string', description: 'Property address and unit as the caller said it.' },
        name: { type: 'string', description: 'The caller\'s name.' },
        phone: { type: 'string', description: 'Best number. Omit to use the number they called from.' },
        issue: { type: 'string', description: 'What is wrong, since when, and whether it is getting worse, in 1 to 3 sentences.' },
        urgency: { type: 'string', enum: ['low', 'normal', 'high', 'emergency'], description: 'emergency only for gas, fire or smoke, flooding, burst pipe, sparks, no heat in cold weather, lockout or broken entry door.' },
        access_ok: { type: 'boolean', description: 'True if maintenance may enter when nobody is home. Omit if not asked.' },
      },
      required: ['issue'],
    },
  },
  {
    key: 'estimate',
    catalogKey: 'estimate',
    endpoint: 'estimate',
    tool: 'submit_estimate',
    maxPerCall: 2,
    triggers: [
      /\b(estimate|quote|ballpark|how much (would|will|does|do|is|for)|what (would|will) it cost|price (for|of|to)|cost (to|for|of)|square (feet|foot|metres|meters)|sq\.? ?(ft|feet)|rough (price|cost|number))\b/i,
    ],
    filler: ['Let me work that out for you.', 'One moment while I run the numbers.', 'Give me a second to put that together.'],
    hint:
      'A quick estimate is open. Ask ONE question at a time, skipping what you know: (1) what kind of job it is; (2) the size, in square feet or the closest measure they know (if they do not know, ask for a rough guess); ' +
      '(3) materials or finish if they have a preference; (4) their name. Confirm the number they are calling from, the estimate will be texted there. Then call submit_estimate ONCE. ' +
      'Give ONLY the range and timeline the tool returns, always as preliminary, with the final price confirmed after the team inspects the job. Never invent or adjust a price or a timeline yourself. If the tool says it needs a size, ask for a rough guess and call it again. If the tool says no price is available, say the team will prepare a proper quote. ' +
      'Example: caller "How much to replace a roof, about two thousand square feet?" You: "Happy to give you a ballpark. Is it a full tear-off or an overlay?" Then: "Any preference on materials?" Then: "And your name?" Then submit.',
    description: 'Create a preliminary price estimate for a job after you know the job type and size. Returns a range from the business\'s own price list, never from your own guess.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The caller\'s name.' },
        phone: { type: 'string', description: 'Number to text the estimate to. Omit to use the number they called from.' },
        email: { type: 'string', description: 'Only if offered.' },
        job_type: { type: 'string', description: 'The kind of job, as the caller described it (for example "roof replacement").' },
        dimensions: { type: 'number', description: 'Size as a number (square feet when the caller speaks in square feet). Omit if truly unknown.' },
        materials: { type: 'string', description: 'Materials or finish preference if they gave one.' },
        notes: { type: 'string', description: 'Anything else that affects the price.' },
      },
      required: ['job_type'],
    },
  },
  {
    key: 'statusync',
    catalogKey: 'statusync',
    endpoint: 'statusync',
    tool: 'check_job_status',
    maxPerCall: 3,
    triggers: [
      /\b(where (is|are|'?s)|status of|(is|are) (it|they|he|she|my \w+) on (the|its|their|his|her) way|on (the|its|my) way|how (long|far)|eta|arriv(e|es|ing|al)|when (will|is|does|can).{0,40}(arrive|come|get here|deliver\w*|be here)|my (order|technician|driver|crew|delivery|package|shipment|job|installer|plumber|electrician)|track(ing)?)\b/i,
    ],
    filler: ['Let me check on that.', 'One moment while I look that up.', 'Give me a second to find it.'],
    hint:
      'The caller may be asking where their order, delivery, crew or technician is. Call check_job_status ONCE with the phone number you are on (do not ask for it unless this is a web call with no number; then ask for the number on the booking, never look anyone up by name). ' +
      'Read back ONLY what the tool says, in plain words. Never guess an arrival time. If nothing is found, say you could not find a job under that number and offer to take a message for the team. ' +
      'Example: caller "Where is my technician?" You: "Let me check on that for you." Then check_job_status. Then read the status and any arrival estimate it returns.',
    description: 'Look up the live status of the caller\'s job or delivery by their phone number or name.',
    parameters: {
      type: 'object',
      properties: {
        phone: { type: 'string', description: 'Phone number on the booking. Omit to use the number they called from. On a web call, ask for the number on the booking.' },
      },
      required: [],
    },
  },
];

const BY_TOOL = Object.fromEntries(REGISTRY.map((e) => [e.tool, e]));

async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Which registry automations this account has switched on. One query, any failure means "none".
export async function loadActiveAutomations(env, userId) {
  const live = new Set();
  if (!userId || !env.DASHBOARD) return live;
  try {
    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    const { data } = await supabase
      .from('user_automations')
      .select('is_enabled, automation_catalog!inner(key, is_active)')
      .eq('user_id', userId)
      .eq('is_enabled', true)
      .in('automation_catalog.key', REGISTRY.map((e) => e.catalogKey));
    const keys = new Set((data || []).filter((r) => r.automation_catalog?.is_active).map((r) => r.automation_catalog.key));
    for (const e of REGISTRY) if (keys.has(e.catalogKey)) live.add(e.key);
  } catch (err) {
    console.error('[Automations] enabled check failed:', err.message);
  }
  return live;
}

// Called once per caller turn, before the prompt is built. Pure code: costs nothing until a trigger matches.
export function engageAutomations(session, text) {
  if (!session.automations?.size || session.isDemo) return;
  session.autoDone = session.autoDone || {};
  session.autoTries = session.autoTries || {};
  const turn = session.callerTurns || 0;
  const cur = session.autoEngaged;
  if (cur && (turn > cur.untilTurn || (session.autoDone[cur.key] || 0) >= BY_KEY(cur.key).maxPerCall)) session.autoEngaged = null;

  const said = String(text || '');
  for (const e of REGISTRY) {
    if (!session.automations.has(e.key)) continue;
    if ((session.autoDone[e.key] || 0) >= e.maxPerCall || (session.autoTries[e.key] || 0) >= MAX_TRIES) continue;
    if (e.triggers.some((re) => re.test(said))) {
      session.autoEngaged = { key: e.key, untilTurn: turn + ENGAGE_TURNS };
      console.log(`[Automations] engaged ${e.key} on turn ${turn}`);
      return;
    }
  }
}

function BY_KEY(key) {
  return REGISTRY.find((e) => e.key === key);
}

export function automationHints(session) {
  const cur = session.autoEngaged;
  if (!cur) return [];
  const e = BY_KEY(cur.key);
  return e ? [e.hint] : [];
}

export function automationTools(session) {
  const cur = session.autoEngaged;
  if (!cur || session.isDemo) return [];
  const e = BY_KEY(cur.key);
  if (!e) return [];
  return [{ type: 'function', function: { name: e.tool, description: e.description, parameters: e.parameters } }];
}

export function isAutomationTool(name) {
  return Object.prototype.hasOwnProperty.call(BY_TOOL, name);
}

export function automationFiller(toolName) {
  return BY_TOOL[toolName]?.filler || null;
}

const GENERIC_FAIL =
  'Say you cannot complete that right now. Offer to have the team follow up, and use take_message if the caller agrees.';

export async function runAutomation(session, toolName, args) {
  const e = BY_TOOL[toolName];
  if (!e || session.isDemo || !session.automations?.has(e.key)) return { ok: false, error: 'unknown_tool' };
  session.autoTries = session.autoTries || {};
  session.autoDone = session.autoDone || {};
  session.autoTries[e.key] = (session.autoTries[e.key] || 0) + 1;
  if (session.autoTries[e.key] > MAX_TRIES) {
    return { ok: false, error: 'call_limit', instruction: 'Say you have already noted this and the team will follow up. Do not call this tool again.' };
  }
  if (!session.env?.DASHBOARD || !session.env?.SUPABASE_SERVICE_ROLE_KEY) {
    return { ok: false, error: 'service_unavailable', instruction: GENERIC_FAIL };
  }
  try {
    const token = await sha256Hex(`${session.env.SUPABASE_SERVICE_ROLE_KEY}:${e.endpoint}`);
    const body = { ...(args || {}), user_id: session.userId, call_id: session.callId || null, caller_number: session.callerNumber || null };
    if (!body.phone) body.phone = session.callerNumber || null;
    const req = session.env.DASHBOARD.fetch(`https://dashboard.internal/api/internal/${e.endpoint}`, {
      method: 'POST',
      headers: { 'x-cron-token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const res = await Promise.race([req, new Promise((resolve) => setTimeout(() => resolve(null), 25000))]);
    if (!res || !res.ok) return { ok: false, error: 'service_unavailable', instruction: GENERIC_FAIL };
    const out = await res.json();
    if (out.ok) {
      session.autoDone[e.key] = (session.autoDone[e.key] || 0) + 1;
      session.autoEngaged = null; // the tool leaves the next turn's list until the caller raises it again
      return { ok: true, instruction: out.say || 'Tell the caller it is done.' };
    }
    // Caller-fixable problems come with their own wording; everything else is not the caller's problem.
    const code = out.skipped || out.error || 'unavailable';
    return { ok: false, error: code, instruction: out.say || GENERIC_FAIL };
  } catch (err) {
    console.error(`[Automations] ${e.key} failed:`, err.message);
    return { ok: false, error: 'service_unavailable', instruction: GENERIC_FAIL };
  }
}
