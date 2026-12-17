import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// content/find-passage.js is a classic script (it is injected into pages), so load it the way
// a page would and pick up the function it defines.
const src = fs.readFileSync(new URL('../content/find-passage.js', import.meta.url), 'utf8');
const sandbox = {};
vm.runInNewContext(`${src}\nthis.findPassage = findPassage;`, sandbox);
const { findPassage } = sandbox;

const text = 'Consumer   lag is the gap\nbetween the newest message and the one a consumer has read.\n\nWatch the trend, not the number.';

test('findPassage finds an exact quote regardless of whitespace and case', () => {
  const hit = findPassage(text, 'lag is the GAP between the newest message');
  assert.equal(hit.mode, 'exact');
  assert.equal(text.slice(hit.start, hit.end), 'lag is the gap\nbetween the newest message');
});

test('findPassage falls back to the first words when the model paraphrased the end', () => {
  const hit = findPassage(text, 'between the newest message and the one a consumer has read today, carefully');
  assert.equal(hit.mode, 'prefix');
  assert.equal(text.slice(hit.start, hit.end), 'between the newest message and the one a');
  const short = findPassage(text, 'Watch the trend, not the numbers');
  assert.equal(short.mode, 'prefix');
  assert.equal(text.slice(short.start, short.end), 'Watch the trend, not the');
});

test('findPassage returns null for empty, tiny or absent quotes', () => {
  assert.equal(findPassage(text, ''), null);
  assert.equal(findPassage(text, 'the'), null);
  assert.equal(findPassage(text, 'completely unrelated words that never appear here'), null);
  assert.equal(findPassage('', 'anything at all here'), null);
});
