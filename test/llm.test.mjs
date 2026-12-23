// A rate-limited main model is used again as soon as the provider's wait has passed.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as llm from '../src/edge/services/llm.js';

console.log = console.warn = () => {};
const generate = llm.generateWithTools || llm.default.generateWithTools;

test('falls back while the main model is limited, then goes straight back', async () => {
  const env = { GROQ_API_KEY: 'x', OPENROUTER_API_KEY: 'y', GROQ_MODELS: 'main', LLM_CHAIN: 'groq,openrouter' };
  const asked = [];
  let limited = true;
  globalThis.fetch = async (url, o) => {
    const { model } = JSON.parse(o.body);
    asked.push(model);
    if (model === 'main' && limited) return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }));
  };
  await generate(env, [{ role: 'user', content: 'a' }]);
  assert.deepEqual(asked, ['main', 'google/gemma-4-26b-a4b-it:free']);
  limited = false;
  await new Promise((r) => setTimeout(r, 1600));
  asked.length = 0;
  await generate(env, [{ role: 'user', content: 'b' }]);
  assert.deepEqual(asked, ['main']);
});
