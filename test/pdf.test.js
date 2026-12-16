import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { PDF_LIMITS, extractPdfText, checkPdfLimits, fileNameFromUrl, base64ToBytes } from '../core/pdf.js';

// The tests exercise the exact pdf.js build the extension ships. That build warns once on
// load that Node should use the `legacy` build; it works for text extraction, so mute it.
const log = console.log;
console.log = () => {}; // pdf.js prints its warnings with console.log
const pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
console.log = log;
pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const read = (name) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

test('extractPdfText returns the text, page count and metadata title', async () => {
  const out = await extractPdfText(pdfjs, read('text.pdf'));
  assert.equal(out.numPages, 1);
  assert.equal(out.pagesRead, 1);
  assert.equal(out.title, 'Attention Is All You Need');
  assert.match(out.text, /^Attention Is All You Need\nThe dominant sequence/);
  assert.match(out.text, /Transformer\.$/);
});

test('extractPdfText separates pages and stops once maxChars is reached', async () => {
  const all = await extractPdfText(pdfjs, read('text3.pdf'));
  assert.equal(all.numPages, 3);
  assert.equal(all.pagesRead, 3);
  assert.match(all.text, /Page 1 line 20[^]*\n\nPage 2 heading/);
  const cut = await extractPdfText(pdfjs, read('text3.pdf'), { maxChars: 100 });
  assert.equal(cut.pagesRead, 1);
  assert.ok(cut.text.length <= 100);
});

test('extractPdfText returns empty text for a PDF without a text layer', async () => {
  const out = await extractPdfText(pdfjs, read('blank.pdf'));
  assert.equal(out.text, '');
  assert.equal(out.numPages, 1);
  assert.equal(out.title, '');
});

test('checkPdfLimits allows small files and names the limit that was exceeded', () => {
  assert.equal(checkPdfLimits({ bytes: 1000, numPages: 3 }), null);
  assert.match(checkPdfLimits({ bytes: PDF_LIMITS.maxBytes + 1, numPages: 3 }), /20 MB/);
  assert.match(checkPdfLimits({ bytes: 1000, numPages: PDF_LIMITS.maxPages + 1 }), /100 pages/);
});

test('fileNameFromUrl uses the last path segment, decoded, with a .pdf fallback', () => {
  assert.equal(fileNameFromUrl('https://arxiv.org/pdf/1706.03762'), '1706.03762.pdf');
  assert.equal(fileNameFromUrl('https://x.test/a/My%20Paper.pdf?dl=1'), 'My Paper.pdf');
  assert.equal(fileNameFromUrl('https://x.test/'), 'document.pdf');
  assert.equal(fileNameFromUrl('not a url'), 'document.pdf');
});

test('base64ToBytes decodes to the original bytes', () => {
  const bytes = read('text.pdf');
  const b64 = Buffer.from(bytes).toString('base64');
  assert.deepEqual(base64ToBytes(b64), bytes);
});
