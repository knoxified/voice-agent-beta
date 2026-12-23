// Email capture behaviour the owner relies on. Run with: npm test
// Covers commits ea93e29, 62acac4, ab73257 and the phrases from the 22-23 Dec 2026 calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CallSession } from '../src/edge/durable_objects/CallSession.js';
import * as E from '../src/edge/services/emailCapture.js';
import * as F from '../src/edge/services/emailFix.js';

console.log = () => {};
globalThis.fetch = async (url) => {
  const bad = /knoxifidt|sofar/.test(String(url));
  return new Response(JSON.stringify(bad ? { Status: 3 } : { Status: 0, Answer: [{}] }));
};

function call(cap = {}) {
  const s = Object.create(CallSession.prototype);
  Object.assign(s, { messages: [], said: [], callerTurns: 0, nameAsks: 0, callerName: 'Knox', provider: 'web', ws: null, env: {},
    speak: async (t) => s.said.push(t), sendToBrowser: () => {},
    emailCap: { active: true, buf: '', pending: null, tries: 0, partialTurns: 0, ...cap } });
  s.hear = async (t) => { const handled = await s.handleEmailCapture(t); return { handled, say: handled ? s.said.at(-1) : '' }; };
  return s;
}
const readingBack = (email) => call({ active: false, pending: email, draft: F.newDraft(email) });

test('speech-to-text punctuation is never a dot in the name part', () => {
  for (const t of ['knox.favour@gmail dot com', 'Knox.Favour at gmail dot com.', 'k n o x. f a v o u r at gmail dot com']) {
    assert.equal(E.parseSpokenEmail(t).email, 'knoxfavour@gmail.com', t);
  }
  assert.equal(E.findEmailInText('knox.favour@gmail.com'), 'knoxfavour@gmail.com');
  assert.equal(E.parseSpokenEmail('Tnox.@knoxified dot app.').email, 'tnox@knoxified.app');
});
test('a dot the caller says is kept', () => {
  assert.equal(E.parseSpokenEmail('knox dot favour at gmail dot com').email, 'knox.favour@gmail.com');
});
test('number words become digits, latest sentence wins, asking is judged per sentence', () => {
  assert.equal(E.parseSpokenEmail('knox two thousand and two at gmail dot com').email, 'knox2002@gmail.com');
  assert.equal(E.findEmailInText('no its knox@gmail.com'), 'knox@gmail.com');
  assert.ok(E.isEmailPrompt('Could you share your email?'));
  assert.ok(!E.isEmailPrompt('I will email you. How long have you waited?'));
});
test('yes-but is a correction, remove the dots edits, repeat re-reads', async () => {
  assert.equal(E.yesNo('yes but remove the dots'), null);
  const d = F.newDraft('knox.favour@gmail.com'); F.applyCorrection(d, 'remove the dots');
  assert.equal(F.draftEmail(d), 'knoxfavour@gmail.com');
  assert.match((await readingBack('knox@gmail.com').hear('say it again')).say, /K, N, O, X/);
});
test('chatter does not rewrite a heard address', () => {
  const d = F.newDraft('knoxfavour@gmail.com');
  F.applyCorrection(d, 'honestly I really think we should probably sort something nice out today');
  assert.equal(F.draftEmail(d), 'knoxfavour@gmail.com');
});
test('"the first part is wrong" keeps the ending and asks only for the first part', async () => {
  const s = readingBack('tnox@knoxified.app');
  assert.match((await s.hear('The first part is wrong.')).say, /before the at sign/);
  assert.match((await s.hear('k n o x')).say, /K, N, O, X, at, .*dot app/);
  await s.hear('yes');
  assert.equal(s.confirmedEmail, 'knox@knoxified.app');
});
test('"the ending is wrong" keeps the first part', async () => {
  const s = readingBack('knox@gmail.com');
  assert.match((await s.hear('knox is right but the ending is wrong')).say, /after the at sign/);
  await s.hear('yahoo dot com');
  assert.equal(s.emailCap.pending, 'knox@yahoo.com');
});
test('a missed letter walks through the pieces', async () => {
  assert.match((await readingBack('tnox@knoxified.app').hear('You missed the first letter')).say, /Is T, N, O, X right/);
});
test('a plain no asks where it went wrong', async () => {
  assert.match((await readingBack('tnox@knoxified.app').hear('No.')).say, /Where did I miss it/);
});
test('a booking question keeps the draft, and the next yes is checked again', async () => {
  const s = readingBack('knox@gmail.com');
  assert.equal((await s.hear('Are you free on Friday?')).handled, false);
  assert.match((await s.hear('yes')).say, /Just to be sure/);
  await s.hear('yes');
  assert.equal(s.confirmedEmail, 'knox@gmail.com');
});
test('the 23 Dec call goes to two parts and never says take your time', async () => {
  const s = call();
  await s.hear('Okay.');
  await s.hear('Okay. Knoxas...sofar.app.');
  await s.hear('K n x. @knox I f I d t dot com.');
  assert.equal(s.emailCap.step, 'localcheck');
  assert.ok(!s.said.some((t) => /take your time/i.test(t)));
});
test('two parts: the confirmed first part stays locked', async () => {
  const s = call();
  assert.match((await s.hear('knox@knoxifidt.com')).say, /Before the at sign I have K, N, O, X/);
  assert.match((await s.hear('yes')).say, /after the at sign/);
  assert.match((await s.hear('knoxified dot app')).say, /K, N, O, X, at, /);
  assert.equal(s.emailCap.pending, 'knox@knoxified.app');
});
test('while asking for the ending, the caller can go back to the first part', async () => {
  const s = call();
  await s.hear('knox@knoxifidt.com');
  await s.hear('yes');
  assert.match((await s.hear('the first part is wrong')).say, /Before the at sign I have/);
});
test('the known name fixes a similar-sounding mishearing, but the caller can overrule it', async () => {
  for (const heard of ['bnox@gmail.com', 'tnox@gmail.com', 'nox@gmail.com', 'bnox2002@gmail.com']) {
    const s = call();
    await s.hear(heard);
    assert.match(s.emailCap.pending, /^knox(2002)?@gmail\.com$/, heard);
  }
  const s = call();
  await s.hear('bnox@gmail.com');
  await s.hear('no, it is b n o x');
  assert.equal(s.emailCap.pending, 'bnox@gmail.com');
});
test('an unrelated address is left alone', () => {
  assert.equal(F.fitToName('favour', 'Knox'), 'favour');
  assert.equal(F.fitToName('bob', 'Rob'), 'bob');
  assert.equal(F.fitToName('knoxfavour', 'Knox'), 'knoxfavour');
});
