import test from 'node:test';
import assert from 'node:assert/strict';

import { streamMessage, ApiError, friendlyError } from '../core/llm.js';
import { summarize } from '../core/summarize.js';
import { MODELS, PROVIDERS, modelsFor, availableModels, pickModel, providersWithKeys, costUsd } from '../core/models.js';
import { ADAPTERS } from '../core/providers.js';
import { BUILT_IN_PERSONAS } from '../core/personas.js';
import { keysFromEnv } from '../eval/run.js';
import { VALID, sseResponse } from './helpers.js';

const persona = BUILT_IN_PERSONAS[2];
const page = { title: 'T', url: 'https://example.test/', text: 'Some page text. '.repeat(40) };
const pieces = (text, n = 11) => text.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g'));

function sse(lines, { chunkSize = 41 } = {}) {
  const bytes = new TextEncoder().encode(lines.join(''));
  const stream = new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += chunkSize) c.enqueue(bytes.slice(i, i + chunkSize));
      c.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** OpenAI Chat Completions wire format, including the usage-only final chunk and [DONE]. */
function openaiResponse(text, { finish = 'stop' } = {}) {
  const chunk = (o) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', usage: null, ...o })}\n\n`;
  return sse([
    chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }),
    ...pieces(text).map((t) => chunk({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] })),
    chunk({ choices: [{ index: 0, delta: {}, finish_reason: finish }] }),
    chunk({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 } }),
    'data: [DONE]\n\n',
  ]);
}

/** Gemini streamGenerateContent?alt=sse wire format, with a thought part to be ignored. */
function geminiResponse(text, { finish = 'STOP' } = {}) {
  const chunk = (o) => `data: ${JSON.stringify(o)}\r\n\r\n`;
  const parts = pieces(text);
  return sse([
    chunk({ candidates: [{ content: { role: 'model', parts: [{ text: 'Planning the summary…', thought: true }] }, index: 0 }] }),
    ...parts.map((t, i) =>
      chunk({
        candidates: [{ content: { role: 'model', parts: [{ text: t }] }, index: 0, ...(i === parts.length - 1 ? { finishReason: finish } : {}) }],
        usageMetadata: { promptTokenCount: 150, candidatesTokenCount: i + 1, thoughtsTokenCount: 30 },
      }),
    ),
  ]);
}

function recorder(responder) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return responder(calls.length);
  };
  impl.calls = calls;
  return impl;
}

// ---------- registry ----------

test('every provider offers two or three models, each with a price and a provider key label', () => {
  for (const id of Object.keys(PROVIDERS)) {
    const models = modelsFor(id);
    assert.ok(models.length >= 2 && models.length <= 3, `${id} has ${models.length} models`);
    assert.ok(ADAPTERS[id], `${id} has an adapter`);
    assert.ok(PROVIDERS[id].keyLabel && PROVIDERS[id].envVars.length);
  }
  for (const m of MODELS) {
    assert.ok(PROVIDERS[m.provider], m.id);
    assert.ok(m.inputPerMTok > 0 && m.outputPerMTok > 0 && m.name && m.label, m.id);
  }
  assert.equal(new Set(MODELS.map((m) => m.id)).size, MODELS.length, 'model ids are unique');
});

test('the model list follows the keys that are present', () => {
  assert.deepEqual(availableModels({}), []);
  assert.deepEqual(providersWithKeys({ openai: '  ', google: 'g' }), ['google']);
  assert.deepEqual(availableModels({ openai: 'k' }).map((m) => m.provider), ['openai', 'openai', 'openai']);
  const both = availableModels({ google: 'g', anthropic: 'a' }).map((m) => m.provider);
  assert.deepEqual([...new Set(both)], ['anthropic', 'google']);
});

test('pickModel keeps a usable choice and otherwise falls back to a provider default', () => {
  assert.equal(pickModel('gpt-6.2-sol', { openai: 'k' }), 'gpt-6.2-sol');
  assert.equal(pickModel('gpt-6.2-sol', { google: 'k' }), 'gemini-3.5-flash-lite', 'key removed: use the default of what is left');
  assert.equal(pickModel(null, { openai: 'k', anthropic: 'k' }), 'claude-haiku-5-5');
  assert.equal(pickModel('claude-haiku-5-5', {}), null);
});

test('scheduled price changes apply from their start date', () => {
  const usage = { input_tokens: 1_000_000, output_tokens: 1_000_000 };
  assert.equal(costUsd('gemini-3.8-flash', usage, new Date('2026-12-31T23:00:00Z')), 0.75 + 3.75);
  assert.equal(costUsd('gemini-3.8-flash', usage, new Date('2027-01-01T00:00:00Z')), 1.5 + 7.5);
  assert.equal(costUsd('gpt-6-luna', usage), 0.1 + 0.5);
});

test('benchmark keys are read from each provider’s environment variables', () => {
  assert.deepEqual(keysFromEnv({ OPENAI_API_KEY: ' o ', GOOGLE_API_KEY: 'g', OTHER: 'x' }), { openai: 'o', google: 'g' });
  assert.deepEqual(keysFromEnv({ GEMINI_API_KEY: 'first', GOOGLE_API_KEY: 'second' }), { google: 'first' });
  assert.deepEqual(keysFromEnv({}), {});
});

// ---------- OpenAI ----------

test('OpenAI: request shape, streamed text and usage', async () => {
  const text = JSON.stringify(VALID);
  const f = recorder(() => openaiResponse(text));
  const seen = [];
  const out = await streamMessage({
    apiKey: 'sk-test',
    model: 'gpt-6-luna',
    system: 'SYS',
    messages: [{ role: 'user', content: 'hi' }],
    onText: (d) => seen.push(d),
    fetchImpl: f,
  });

  const call = f.calls[0];
  assert.equal(call.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(call.headers.authorization, 'Bearer sk-test');
  assert.equal(call.body.model, 'gpt-6-luna');
  assert.equal(call.body.stream, true);
  assert.deepEqual(call.body.stream_options, { include_usage: true });
  assert.deepEqual(call.body.messages, [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'hi' }]);
  assert.ok(!('x-api-key' in call.headers), 'no Anthropic headers leak into OpenAI requests');

  assert.equal(out.text, text);
  assert.equal(seen.join(''), text);
  assert.ok(seen.length > 5);
  assert.deepEqual(out.usage, { input_tokens: 120, output_tokens: 80 });
  assert.equal(out.stopReason, 'stop');
});

test('OpenAI: finish_reason "length" is reported as max_tokens, and errors are readable', async () => {
  const cut = await streamMessage({ apiKey: 'k', model: 'gpt-6.1-terra', system: 's', messages: [], fetchImpl: recorder(() => openaiResponse('{"title":"x', { finish: 'length' })) });
  assert.equal(cut.stopReason, 'max_tokens');

  const bad = async () => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-test.', type: 'invalid_request_error', code: 'invalid_api_key' } }), { status: 401 });
  await assert.rejects(
    streamMessage({ apiKey: 'k', model: 'gpt-6-luna', system: 's', messages: [], fetchImpl: bad }),
    (err) => err instanceof ApiError && err.provider === 'openai' && friendlyError(err) === 'OpenAI rejected the API key. Check it in Settings.',
  );
});

// ---------- Gemini ----------

test('Gemini: request shape, streamed text without thoughts, and usage including thinking tokens', async () => {
  const text = JSON.stringify(VALID);
  const f = recorder(() => geminiResponse(text));
  const out = await streamMessage({
    apiKey: 'AIza-test',
    model: 'gemini-3.8-flash',
    system: 'SYS',
    messages: [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2' },
    ],
    fetchImpl: f,
  });

  const call = f.calls[0];
  assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse');
  assert.equal(call.headers['x-goog-api-key'], 'AIza-test');
  assert.ok(!call.url.includes('AIza'), 'the key is sent in a header, never in the URL');
  assert.deepEqual(call.body.system_instruction, { parts: [{ text: 'SYS' }] });
  assert.deepEqual(call.body.contents.map((c) => c.role), ['user', 'model', 'user']);
  assert.deepEqual(call.body.contents[1].parts, [{ text: 'a1' }]);

  assert.equal(out.text, text, 'thought parts are not part of the answer');
  const n = pieces(text).length;
  assert.deepEqual(out.usage, { input_tokens: 150, output_tokens: n + 30 });
  assert.equal(out.stopReason, 'stop');
});

test('Gemini: a bad key (HTTP 400), a blocked prompt and MAX_TOKENS are all handled', async () => {
  const badKey = async () => new Response(JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }), { status: 400 });
  await assert.rejects(
    streamMessage({ apiKey: 'k', model: 'gemini-4-carbon', system: 's', messages: [], fetchImpl: badKey }),
    (err) => friendlyError(err) === 'Google rejected the API key. Check it in Settings.',
  );

  const blocked = async () => sse([`data: ${JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } })}\n\n`]);
  await assert.rejects(
    streamMessage({ apiKey: 'k', model: 'gemini-4-carbon', system: 's', messages: [], fetchImpl: blocked }),
    (err) => err instanceof ApiError && /declined this page \(SAFETY\)/.test(err.message),
  );

  const cut = await streamMessage({ apiKey: 'k', model: 'gemini-3.5-flash-lite', system: 's', messages: [], fetchImpl: recorder(() => geminiResponse('{"title":"x', { finish: 'MAX_TOKENS' })) });
  assert.equal(cut.stopReason, 'max_tokens');
});

// ---------- validation + retry on every provider ----------

for (const [model, respond] of [
  ['gpt-6-luna', openaiResponse],
  ['gemini-3.8-flash', geminiResponse],
]) {
  test(`${model}: an invalid reply is retried once with the validation errors`, async () => {
    const bad = JSON.stringify({ ...VALID, key_points: ['just one'] });
    const f = recorder((n) => respond(n === 1 ? bad : JSON.stringify(VALID)));
    const partials = [];
    const out = await summarize({ apiKey: 'k', model, persona, page, fetchImpl: f, onPartial: (p) => partials.push(p) });

    assert.equal(out.ok, true);
    assert.deepEqual(out.summary, VALID);
    assert.equal(out.firstAttemptValid, false);
    assert.equal(f.calls.length, 2);
    assert.ok(partials.length > 3, 'streams partial JSON');

    const retryBody = JSON.stringify(f.calls[1].body);
    assert.match(retryBody, /failed validation/);
    assert.match(retryBody, /key_points: expected at least 3 items, got 1/);
    assert.ok(retryBody.includes(JSON.stringify(bad).slice(1, -1)), 'the failed reply is shown back to the model');
    assert.ok(out.costUsd > 0);
    assert.equal(out.usage.input_tokens, model.startsWith('gpt') ? 240 : 300);
  });
}

// ---------- PDF attachments ----------

const PARTS = [
  { type: 'pdf', data: 'JVBERi0=', filename: 'scan.pdf' },
  { type: 'text', text: 'Summarize.' },
];

test('Anthropic: PDF parts become a document block before the text block', async () => {
  const rec = recorder(() => sseResponse('{}'));
  await streamMessage({
    apiKey: 'k',
    model: 'claude-haiku-5-5',
    system: 's',
    messages: [{ role: 'user', content: PARTS }, { role: 'assistant', content: 'a' }],
    fetchImpl: rec,
  });
  assert.deepEqual(rec.calls[0].body.messages[0].content, [
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' } },
    { type: 'text', text: 'Summarize.' },
  ]);
  assert.equal(rec.calls[0].body.messages[1].content, 'a');
});

test('OpenAI: PDF parts become a file input with a data URL', async () => {
  const rec = recorder(() => openaiResponse('{}'));
  await streamMessage({ apiKey: 'k', model: 'gpt-6-luna', system: 's', messages: [{ role: 'user', content: PARTS }], fetchImpl: rec });
  assert.deepEqual(rec.calls[0].body.messages[1].content, [
    { type: 'file', file: { filename: 'scan.pdf', file_data: 'data:application/pdf;base64,JVBERi0=' } },
    { type: 'text', text: 'Summarize.' },
  ]);
});

test('Gemini: PDF parts become inline_data before the text part', async () => {
  const rec = recorder(() => geminiResponse('{}'));
  await streamMessage({ apiKey: 'k', model: 'gemini-4-carbon', system: 's', messages: [{ role: 'user', content: PARTS }], fetchImpl: rec });
  assert.deepEqual(rec.calls[0].body.contents[0].parts, [
    { inline_data: { mime_type: 'application/pdf', data: 'JVBERi0=' } },
    { text: 'Summarize.' },
  ]);
});
