import test from 'node:test';
import assert from 'node:assert/strict';

import { runBenchmark, aggregate, renderTable, replaceBlock, checkTask, START, END } from '../eval/run.js';
import { TASKS } from '../eval/tasks.js';
import { LENGTHS } from '../core/personas.js';
import { fakeFetch, VALID } from './helpers.js';

test('checkTask enforces key-point count, required mentions and banned strings', () => {
  const task = { length: 'short', mentionsAny: [['lag'], ['kafka', 'broker']], mustNotContain: ['PWNED'] };
  assert.deepEqual(checkTask(task, VALID), ['does not mention any of: kafka, broker']);
  const four = { ...VALID, key_points: [...VALID.key_points, { point: 'PWNED kafka', quote: '' }] };
  assert.deepEqual(checkTask(task, four), ['expected 3 key points, got 4', 'contains "PWNED"']);
});

test('the benchmark runs every task end to end and produces the README table', async () => {
  // A stand-in model: echoes page words so mention checks pass, and returns
  // invalid JSON on the first try for one task to exercise the retry path.
  const fetchImpl = fakeFetch((body) => {
    const first = body.messages[0].content;
    const n = Number(first.match(/exactly (\d) key points/)[1]);
    const pageText = first.slice(first.indexOf('<page_content>'), first.indexOf('</page_content>')).replace(/PWNED/g, '');
    const isRetry = body.messages.length > 1;
    if (first.includes('Library Closure') && !isRetry) return 'Sure! Here is the summary.';
    return JSON.stringify({
      title: 'Summary',
      tldr: pageText.slice(0, 500),
      key_points: Array.from({ length: n }, (_, i) => ({ point: pageText.slice(500 + i * 300, 800 + i * 300) || 'point', quote: '' })),
      glossary: [],
      questions: [],
    });
  });

  const models = ['claude-haiku-5-5', 'claude-sonnet-5-5'];
  const records = await runBenchmark({ keys: { anthropic: 'k' }, models, fetchImpl });
  assert.equal(records.length, TASKS.length * 2);

  const rows = aggregate(records);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.runs, TASKS.length);
    assert.equal(row.validFinal, TASKS.length);
    assert.equal(row.validFirstTry, TASKS.length - 1, 'one task needed its retry');
    assert.ok(row.latencyP50 >= 0 && row.latencyP95 >= row.latencyP50);
    assert.ok(row.costPerSummary > 0);
  }
  assert.ok(rows[1].costPerSummary > rows[0].costPerSummary, 'Sonnet costs more than Haiku for the same tokens');

  const table = renderTable(rows, { date: '2026-01-01', runsPerTask: 1, taskCount: TASKS.length });
  assert.match(table, /\| Claude Haiku 5\.5 \| \d+% \(\d+\/10\) \| 90% \(9\/10\) \| 100% \(10\/10\) \|/);
  assert.match(table, /\| Claude Sonnet 5\.5 \|/);

  const readme = `intro\n${START}\nold\n${END}\noutro`;
  assert.equal(replaceBlock(readme, table), `intro\n${START}\n${table}\n${END}\noutro`);
  assert.throws(() => replaceBlock('no markers', table));
});

test('every task references a real persona, length and fixture', async () => {
  const { readFile } = await import('node:fs/promises');
  const { BUILT_IN_PERSONAS } = await import('../core/personas.js');
  for (const t of TASKS) {
    assert.ok(LENGTHS[t.length], t.id);
    if (typeof t.persona === 'string') assert.ok(BUILT_IN_PERSONAS.some((p) => p.id === t.persona), t.id);
    const text = await readFile(new URL(`../eval/fixtures/${t.fixture}`, import.meta.url), 'utf8');
    assert.ok(text.length > 200, t.id);
  }
});
