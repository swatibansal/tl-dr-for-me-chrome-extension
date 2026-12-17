import test from 'node:test';
import assert from 'node:assert/strict';

import { entryFrom, addEntry, searchEntries, HISTORY_MAX } from '../core/history.js';
import { VALID } from './helpers.js';

const meta = { persona: 'Manager', url: 'https://example.test/kafka/lag', model: 'Claude Haiku 5.5', language: 'auto' };

test('entryFrom records what is needed to show a summary again, and never the page text', () => {
  const e = entryFrom({ summary: VALID, meta, thread: [{ question: 'Why?', answer: 'Because.' }], now: 1_700_000_000_000 });
  assert.equal(typeof e.id, 'string');
  assert.equal(e.at, 1_700_000_000_000);
  assert.equal(e.title, VALID.title);
  assert.equal(e.url, meta.url);
  assert.equal(e.host, 'example.test');
  assert.equal(e.persona, 'Manager');
  assert.equal(e.model, 'Claude Haiku 5.5');
  assert.deepEqual(e.summary, VALID);
  assert.deepEqual(e.thread, [{ question: 'Why?', answer: 'Because.' }]);
  assert.ok(!('page' in e) && !('text' in e));
});

test('addEntry puts the newest first, replaces an entry with the same id and caps the list', () => {
  const a = entryFrom({ summary: VALID, meta, now: 1 });
  const b = entryFrom({ summary: { ...VALID, title: 'B' }, meta, now: 2 });
  let list = addEntry([], a);
  list = addEntry(list, b);
  assert.deepEqual(list.map((e) => e.title), ['B', VALID.title]);
  const a2 = { ...a, thread: [{ question: 'q', answer: 'a' }] };
  list = addEntry(list, a2);
  assert.equal(list.length, 2);
  assert.deepEqual(list[0].thread, [{ question: 'q', answer: 'a' }]);
  let big = [];
  for (let i = 0; i < HISTORY_MAX + 5; i++) big = addEntry(big, entryFrom({ summary: VALID, meta, now: i }));
  assert.equal(big.length, HISTORY_MAX);
  assert.equal(big[0].at, HISTORY_MAX + 4);
});

test('searchEntries matches title, URL, reader, summary text and follow-ups, case-insensitively', () => {
  const list = [
    entryFrom({ summary: VALID, meta, now: 1 }),
    entryFrom({
      summary: { ...VALID, title: 'Budget vote', key_points: [{ point: 'Fares rise.', quote: '' }, { point: 'Buses added.', quote: '' }, { point: 'The vote was 5 to 4.', quote: '' }] },
      meta: { ...meta, persona: 'Child', url: 'https://news.test/budget' },
      thread: [{ question: 'Who voted?', answer: 'The council.' }],
      now: 2,
    }),
  ];
  assert.equal(searchEntries(list, '').length, 2);
  assert.equal(searchEntries(list, '   ').length, 2);
  assert.deepEqual(searchEntries(list, 'BUDGET').map((e) => e.title), ['Budget vote']);
  assert.deepEqual(searchEntries(list, 'news.test').map((e) => e.title), ['Budget vote']);
  assert.deepEqual(searchEntries(list, 'child').map((e) => e.title), ['Budget vote']);
  assert.deepEqual(searchEntries(list, 'council').map((e) => e.title), ['Budget vote']);
  assert.deepEqual(searchEntries(list, 'offsets').map((e) => e.title), [VALID.title]); // a key point
  assert.equal(searchEntries(list, 'zzz').length, 0);
});
