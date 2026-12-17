import test from 'node:test';
import assert from 'node:assert/strict';

import { ANSWER_SCHEMA, buildAnswerSystemPrompt, buildAnswerMessage, answerQuestion } from '../core/followup.js';
import { requestJson } from '../core/summarize.js';
import { validate } from '../core/schema.js';
import { VALID, fakeFetch } from './helpers.js';

const page = { title: 'Consumer lag', url: 'https://example.test/lag', text: 'Lag is the gap between the newest offset and the consumer offset. '.repeat(10) };
const thread = [{ question: 'What is an offset?', answer: 'A position in a partition.' }];

test('ANSWER_SCHEMA accepts a short answer and rejects extras and empties', () => {
  assert.deepEqual(validate({ answer: 'Yes.' }, ANSWER_SCHEMA), []);
  assert.match(validate({ answer: '' }, ANSWER_SCHEMA).join(), /answer: must not be empty/);
  assert.match(validate({ answer: 'x', extra: 1 }, ANSWER_SCHEMA).join(), /extra: unexpected property/);
  assert.match(validate({}, ANSWER_SCHEMA).join(), /answer: required property is missing/);
});

test('the answer prompts carry the page as data, the summary, earlier turns, the question and the language', () => {
  assert.match(buildAnswerSystemPrompt(), /page_content/);
  assert.match(buildAnswerSystemPrompt(), /"answer"/);
  const msg = buildAnswerMessage({ page, summary: VALID, thread, question: 'How do I alert on it?', language: 'es' });
  assert.match(msg, /<page_content>[^]*Lag is the gap[^]*<\/page_content>/);
  assert.match(msg, /Consumer lag explained/); // the summary
  assert.match(msg, /What is an offset\?[^]*A position in a partition\./); // earlier turn
  assert.match(msg, /Question: How do I alert on it\?/);
  assert.match(msg, /^Output language: Spanish\.$/m);
  assert.doesNotMatch(buildAnswerMessage({ page, summary: VALID, thread: [], question: 'q' }), /Output language/);
});

test('requestJson validates against the given schema and retries once with the errors', async () => {
  const fetch = fakeFetch(['{"answer": ""}', '{"answer": "Watch the lag trend."}']);
  const out = await requestJson({
    apiKey: 'k',
    model: 'claude-haiku-5-5',
    system: 'sys',
    messages: [{ role: 'user', content: 'q' }],
    schema: ANSWER_SCHEMA,
    fetchImpl: fetch,
  });
  assert.equal(out.ok, true);
  assert.deepEqual(out.value, { answer: 'Watch the lag trend.' });
  assert.equal(out.attempts.length, 2);
  assert.match(fetch.calls[1].body.messages[2].content, /answer: must not be empty/);
});

test('answerQuestion streams partial answers and returns the validated answer with cost', async () => {
  const fetch = fakeFetch(['{"answer": "Alert when lag grows for several minutes."}']);
  const partials = [];
  const out = await answerQuestion({
    apiKey: 'k',
    model: 'claude-haiku-5-5',
    page,
    summary: VALID,
    thread,
    question: 'How do I alert on it?',
    fetchImpl: fetch,
    onPartial: (p) => partials.push(p.answer),
  });
  assert.equal(out.ok, true);
  assert.equal(out.value.answer, 'Alert when lag grows for several minutes.');
  assert.ok(partials.length > 1 && partials.at(-1) === out.value.answer);
  assert.ok(out.costUsd > 0 && out.usage.input_tokens > 0);
  assert.match(fetch.calls[0].body.system, /page_content/);
});
