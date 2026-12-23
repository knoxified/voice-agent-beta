// Stage behaviour from the 23 Dec 2026 call that hung up mid-booking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CallSession } from '../src/edge/durable_objects/CallSession.js';

console.log = () => {};
async function after(agent, caller) {
  const s = Object.create(CallSession.prototype);
  Object.assign(s, { agentConfig: { timezone: 'Africa/Lagos' }, env: {}, stage: 'qualified', actionUnlocked: false, callerTurns: 4,
    messages: [{ role: 'assistant', content: agent }, { role: 'user', content: caller }], prefetchAvailability() {} });
  await s.updateStage();
  return s;
}
test('saying when you can come is agreeing to book', async () => {
  for (const [agent, caller] of [
    ['Which day this week would be easiest for you to come in?', 'Today, maybe in the morning. Around 11:00. I don\'t know. Before 02:00.'],
    ['Would a morning or afternoon work better for you?', 'Morning.'],
    ['Does tomorrow work for you?', 'Tomorrow is fine'],
  ]) assert.equal((await after(agent, caller)).actionUnlocked, true, caller);
});
test('other answers do not unlock booking', async () => {
  assert.equal((await after('How long have you had the pain?', 'Since yesterday morning')).actionUnlocked, false);
  assert.equal((await after('Which day would suit you?', "I don't want to come today")).actionUnlocked, false);
});
