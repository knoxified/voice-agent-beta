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

// Automations with no tool of their own: the system triggers them from an event (a call ending), not from the caller's words.
const HOOK_KEYS = ['memomind'];
// Existing capabilities that are not registry tools but must still respect setup state.
const GATE_KEYS = ['appointmate'];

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
      /\b(estimate|quote|ballpark|how much (would|will|does it|do you|is it|is the|for|to|it)|what (would|will) it cost|price (for|of|to)|cost (to|for|of)|square (feet|foot|metres|meters)|sq\.? ?(ft|feet)|rough (price|cost|number))\b/i,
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
    key: 'claimbot',
    catalogKey: 'claimbot',
    endpoint: 'intake',
    extra: { automation: 'claimbot' },
    tool: 'submit_claimbot',
    maxPerCall: 1,
    triggers: [
      /\b(claim|file a claim|accident|crash|collision|damage[d]?|stolen|theft|burglar\w*|break[- ]?in|fire|flood\w*|hail|windshield|totaled|total loss|injur\w*|lost my|my policy|my insurance)\b/i,
    ],
    filler: ['Let me get that recorded.', 'One moment while I file that.', 'Give me a second to note that down.'],
    hint:
      'A claim report is open. Be calm and kind, the caller may be stressed. Ask ONE question at a time, skipping what they already told you: (1) their name; (2) their policy number if they have it (fine if not); (3) what happened, in their words; (4) when and where; (5) whether anyone was hurt; (6) the best number: confirm the one they are calling from. ' +
      'Then call submit_claimbot ONCE. If anyone is hurt or in danger right now, tell them to call emergency services first. Never say whether the claim is covered or approved, and never promise a payout or a timeline. ' +
      'Example: caller "Someone hit my car in the parking lot." You: "I am sorry to hear that. Is everyone okay?" Then: "Can I take your name and policy number if you have it?" Then: "When and where did it happen?" Then submit. After the tool answers, say exactly what its instruction says.',
    description: 'Record an insurance claim report (first notice of loss) after you know what happened. Call once per call.',
    parameters: { type: 'object', properties: {
      name: { type: 'string' }, phone: { type: 'string', description: 'Omit to use the number they called from.' }, email: { type: 'string' },
      policy_number: { type: 'string' }, incident_type: { type: 'string', description: 'For example auto collision, theft, water damage, fire.' },
      incident_date: { type: 'string', description: 'When it happened, as they said it.' }, location: { type: 'string' },
      injuries: { type: 'string', description: 'Whether anyone was hurt, in a few words.' },
      summary: { type: 'string', description: 'What happened, in the caller\'s words, 1 to 4 sentences.' },
    }, required: ['summary'] },
  },
  {
    key: 'screensync',
    catalogKey: 'screensync',
    endpoint: 'intake',
    extra: { automation: 'screensync' },
    tool: 'submit_screensync',
    maxPerCall: 1,
    triggers: [/\b(jobs?|vacanc\w*|apply|applying|application|applicant|resume|cv|hiring|interview|careers?|job openings?|work for you|(the|this|a|that) (position|role))\b/i],
    filler: ['Let me note that down.', 'One moment while I record your details.', 'Give me a second to save that.'],
    hint:
      'A job applicant is calling. Be warm and professional. Ask ONE question at a time, skipping what they told you: (1) their name; (2) which role they are interested in; (3) their relevant experience, in a sentence or two; (4) when they could start or their availability; (5) their pay expectation if they are comfortable sharing; (6) the best number: confirm the one they are calling from. ' +
      'Then call submit_screensync ONCE. Never say whether they will be hired or rejected, never promise an interview, and never discuss pay or role details you were not given. Do not ask about age, family, health, religion or anything personal that is not about the job. ' +
      'Example: caller "I saw you are hiring." You: "Great, thanks for calling. May I have your name?" Then: "Which role caught your eye?" Then: "Tell me a little about your experience." Then submit. After the tool answers, say exactly what its instruction says.',
    description: 'Record a job applicant\'s screening answers after you have their name, the role and their experience. Call once per call.',
    parameters: { type: 'object', properties: {
      name: { type: 'string' }, phone: { type: 'string', description: 'Omit to use the number they called from.' }, email: { type: 'string' },
      position: { type: 'string' }, experience: { type: 'string' }, availability: { type: 'string' }, salary_expectation: { type: 'string' },
      summary: { type: 'string', description: 'The candidate\'s background in their own words, 1 to 4 sentences.' },
    }, required: ['summary'] },
  },
  {
    key: 'returnbot',
    catalogKey: 'returnbot',
    endpoint: 'intake',
    extra: { automation: 'returnbot' },
    tool: 'submit_returnbot',
    maxPerCall: 2,
    triggers: [/\b(return|returning|refund|exchange|send (it )?back|rma|wrong (item|size|color)|damaged (item|order|package)|arrived (broken|damaged)|doesn'?t fit|not what i ordered|money back)\b/i],
    filler: ['Let me log that return.', 'One moment while I record that.', 'Give me a second to put that in.'],
    hint:
      'A return or exchange request is open. Ask ONE question at a time, skipping what you know: (1) their name; (2) the order number; (3) which item; (4) roughly when they bought it; (5) why they want to return it; (6) whether they want a refund or an exchange. Confirm the number they are calling from. ' +
      'Then call submit_returnbot ONCE per item. Never promise a refund amount, a date or that it will be approved. ' +
      'Example: caller "I need to send back a jacket, it is too small." You: "Sorry about that. What is your name and the order number?" Then: "When did you buy it?" Then: "Would you like a refund or a different size?" Then submit. After the tool answers, say exactly what its instruction says.',
    description: 'Record a return or exchange request after you have the order number, the item and the reason.',
    parameters: { type: 'object', properties: {
      name: { type: 'string' }, phone: { type: 'string', description: 'Omit to use the number they called from.' }, email: { type: 'string' },
      order_number: { type: 'string' }, item: { type: 'string' }, purchase_date: { type: 'string', description: 'When they bought it, as they said it.' },
      resolution: { type: 'string', enum: ['refund', 'exchange', 'store credit'] },
      summary: { type: 'string', description: 'The reason for the return, in the caller\'s words.' },
    }, required: ['summary'] },
  },
  {
    key: 'stocksentinel',
    catalogKey: 'stocksentinel',
    endpoint: 'stock',
    tool: 'check_stock',
    maxPerCall: 4,
    triggers: [/\b(in stock|out of stock|do you (still )?have|have you got|got any|availability of|back in stock|restock\w*|how many (do you have|are left)|sold out)\b/i],
    filler: ['Let me check our stock.', 'One moment while I look that up.', 'Give me a second to check.'],
    hint:
      'The caller may be asking whether a product is in stock. Call check_stock with the item as they named it (for example "blue widget"). Say ONLY what the tool says: in stock, only a few left, or out of stock. Never give exact quantities and never promise it will still be there later. ' +
      'If the item is not found, say you cannot see it in the stock list and offer to take a message so the team can confirm. Example: caller "Do you have the large gadget?" You: "Let me check." Then check_stock. Then read the answer.',
    description: 'Check whether a product is in stock, from the business\'s own stock sheet.',
    parameters: { type: 'object', properties: { item: { type: 'string', description: 'The product as the caller named it.' } }, required: ['item'] },
  },
  {
    key: 'pulsepay',
    catalogKey: 'pulsepay',
    endpoint: 'pulsepay-call',
    tool: 'check_balance',
    maxPerCall: 2,
    triggers: [/\b(what do i owe|how much (do|did) i owe|(my|the) (balance|bill|invoice|invoices)|pay (my|the|this) (bill|invoice|balance)|outstanding (balance|invoice|amount)|overdue|i'?ll pay|i will pay|pay (it )?(on|by|next|this)|payment (is|was) (late|due))\b/i],
    filler: ['Let me look at your account.', 'One moment while I check that.', 'Give me a second to pull that up.'],
    hint:
      'A client may be asking what they owe, or promising to pay. Call check_balance right away: it identifies them by the number they are calling from, so you do not need to ask who they are. Read back ONLY what the tool says. ' +
      'If they say when they will pay (for example "Friday" or "the 15th"), pass it as pay_by so reminders pause until then. Never discuss anyone else\'s account, never offer discounts or payment plans, and never take card numbers on the phone: the pay link is sent by text. ' +
      'If the tool says it cannot verify, explain that for security you can only discuss an account when they call from the number on it. Example: caller "How much do I owe?" You: "Let me look at your account." Then check_balance. Then read the invoices and say you are texting the pay link.',
    description: 'Look up the caller\'s open invoices by the number they are calling from, text them a secure pay link, and optionally record the date they promise to pay.',
    parameters: { type: 'object', properties: { pay_by: { type: 'string', description: 'The date the caller promises to pay by, as they said it. Omit if they did not give one.' } }, required: [] },
  },
  {
    key: 'leasesync',
    catalogKey: 'leasesync',
    endpoint: 'leasesync-call',
    tool: 'lease_info',
    maxPerCall: 3,
    triggers: [/\b(my lease|lease (end|ends|expir\w*|renewal|is up)|renew(ing)? (my|the|our) lease|renew my|moving out|move out|when (does|is) my lease|not (going to )?renew(ing)?)\b/i],
    filler: ['Let me look up your lease.', 'One moment while I check that.', 'Give me a second to find it.'],
    hint:
      'A tenant may be asking about their lease. Call lease_info with intent "ask" first: it identifies them by the number they are calling from, so you do not need to ask who they are. Read back ONLY what the tool says. ' +
      'If they clearly say they want to renew, or clearly say they will not renew, call it again with intent "renew" or "not_renewing". Do not guess their intent. Never discuss rent, lease terms, deposits or fees, and never discuss other tenants. ' +
      'If the tool says it cannot verify, explain that for security you can only discuss a lease when they call from the number on it. Example: caller "When does my lease end?" You: "Let me look that up." Then lease_info. Then read the date and ask if they plan to renew.',
    description: 'Look up the caller\'s lease by the number they are calling from, or record that they want to renew or will not renew.',
    parameters: { type: 'object', properties: { intent: { type: 'string', enum: ['ask', 'renew', 'not_renewing'], description: 'ask to look it up; renew or not_renewing only when the caller clearly said so.' } }, required: ['intent'] },
  },
  {
    key: 'taskgen',
    catalogKey: 'taskgen',
    endpoint: 'taskgen-call',
    tool: 'add_task',
    maxPerCall: 3,
    triggers: [/\b(remind (us|the team|him|her)|add (a )?(task|to-?do)|make (a )?note to|have (the team|someone|\w+) (send|prepare|arrange|schedule|review|follow up)|follow up with (me|them|us) (on|about|tomorrow|next))\b/i],
    filler: ['Let me add that.', 'One moment while I note that task.', 'Give me a second to put that on the list.'],
    hint:
      'The caller is asking for something to be DONE by the team (send a document, arrange a meeting, follow up). For a simple "tell them I called" message, use take_message instead. ' +
      'Confirm what needs doing and who it is for, then call add_task ONCE per request with a short clear title. Never promise it will be done by a specific time. ' +
      'Example: caller "Please have Sarah send me the proposal tomorrow." You: "Of course, I will note that for the team." Then add_task with title "Send proposal to caller", assignee "Sarah", due "tomorrow".',
    description: 'Add a follow-up task for the team when a caller asks for something to be done, with a short title, who it is for and when it is due.',
    parameters: { type: 'object', properties: { title: { type: 'string', description: 'What needs to be done, in a short clear sentence.' }, assignee: { type: 'string', description: 'Who it is for, if the caller said.' }, due: { type: 'string', description: 'When it is due, as the caller said it.' } }, required: ['title'] },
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

// Which registry automations this account has switched on AND finished setting up. One query, any failure means "none".
// `live.blocked` lists automations that are on but not ready (for example AppointMate with no calendar connected),
// so the agent can stop promising what it cannot deliver.
export async function loadActiveAutomations(env, userId) {
  const live = new Set();
  live.blocked = new Set();
  if (!userId || !env.DASHBOARD) return live;
  try {
    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    const keys = [...REGISTRY.map((e) => e.catalogKey), ...HOOK_KEYS, ...GATE_KEYS];
    const run = (cols) =>
      supabase.from('user_automations').select(`is_enabled, ${cols}automation_catalog!inner(key, is_active)`)
        .eq('user_id', userId).eq('is_enabled', true).in('automation_catalog.key', keys);
    let { data, error } = await run('setup_status, ');
    // Before the readiness SQL has been run the column does not exist: behave exactly as before instead of switching everything off.
    if (error) ({ data } = await run(''));
    const ready = new Set(), blocked = new Set();
    for (const r of data || []) {
      if (!r.automation_catalog?.is_active) continue;
      (r.setup_status === 'needs_setup' ? blocked : ready).add(r.automation_catalog.key);
    }
    for (const e of REGISTRY) if (ready.has(e.catalogKey)) live.add(e.key);
    for (const k of HOOK_KEYS) if (ready.has(k)) live.add(k);
    for (const k of blocked) live.blocked.add(k);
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
    const body = { ...(args || {}), ...(e.extra || {}), user_id: session.userId, call_id: session.callId || null, caller_number: session.callerNumber || null };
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
