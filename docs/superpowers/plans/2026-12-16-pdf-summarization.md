# PDF Summarization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Summarize PDF tabs: extract text with pdf.js, or send the file to the model when the PDF has no text layer.

**Architecture:** The panel fetches the PDF bytes from inside the tab, `core/pdf.js` extracts text with a vendored pdf.js, and the result enters the existing summarize pipeline. For scanned PDFs the neutral message content becomes an array of parts that each provider adapter maps to its native document input.

**Tech Stack:** Chrome MV3 extension (ES modules, no bundler), pdfjs-dist 4.10.38 vendored, `node --test`, playwright-core e2e.

Spec: `docs/superpowers/specs/2026-12-16-pdf-summarization-design.md`.

---

## File structure

- `vendor/pdfjs/pdf.min.mjs`, `vendor/pdfjs/pdf.worker.min.mjs`, `vendor/pdfjs/LICENSE` — pdf.js 4.10.38.
- `test/fixtures/make-pdfs.js` — generates the PDF fixtures (run once, output committed).
- `test/fixtures/text.pdf` (1 page with text), `test/fixtures/text3.pdf` (3 pages), `test/fixtures/blank.pdf` (1 page, no text).
- `core/pdf.js` — text extraction, limits, filename, base64 decode. Tested by `test/pdf.test.js`.
- `core/prompt.js` — `buildUserContent` (string or parts), system prompt sentence.
- `core/providers.js` — part mapping per adapter.
- `core/summarize.js` — first turn uses `buildUserContent`.
- `sidepanel/panel.js` — PDF branch.
- `e2e/fixtures.js`, `e2e/panel.e2e.js` — PDF checks.
- `README.md` — docs.

---

### Task 1: Vendor pdf.js and create PDF fixtures

**Files:** Create `vendor/pdfjs/*`, `test/fixtures/make-pdfs.js`, `test/fixtures/*.pdf`.

- [ ] Copy `pdf.min.mjs`, `pdf.worker.min.mjs`, `LICENSE` from `pdfjs-dist@4.10.38` into `vendor/pdfjs/`.
- [ ] Write `test/fixtures/make-pdfs.js`:

```js
// Generates the PDF fixtures used by test/pdf.test.js and the e2e suite. Run: node test/fixtures/make-pdfs.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** A valid PDF with one Helvetica text page per entry in `pages` (array of line arrays); [] makes a blank page. */
export function makePdf(pages, { title } = {}) {
  const objs = [];
  const add = (body) => objs.push(body) && objs.length;
  const catalog = add(null);
  const pagesObj = add(null);
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds = [];
  for (const lines of pages) {
    const content = lines.length
      ? `BT /F1 12 Tf 72 720 Td 16 TL ${lines.map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) Tj T*`).join(' ')} ET`
      : '';
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const info = title ? add(`<< /Title (${title}) >>`) : null;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${info ? ` /Info ${info} 0 R` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const lines = [
    'Attention Is All You Need',
    'The dominant sequence transduction models are based on complex recurrent',
    'or convolutional neural networks that include an encoder and a decoder.',
    'We propose a new simple network architecture, the Transformer.',
  ];
  fs.writeFileSync(path.join(here, 'text.pdf'), makePdf([lines], { title: 'Attention Is All You Need' }));
  fs.writeFileSync(path.join(here, 'text3.pdf'), makePdf([1, 2, 3].map((n) => [`Page ${n} heading`, ...Array.from({ length: 20 }, (_, i) => `Page ${n} line ${i + 1} of filler text for extraction.`)])));
  fs.writeFileSync(path.join(here, 'blank.pdf'), makePdf([[]]));
  console.log('wrote text.pdf, text3.pdf, blank.pdf');
}
```

- [ ] Run `node test/fixtures/make-pdfs.js`; expect the three files.
- [ ] Commit: `git add vendor/pdfjs test/fixtures && git commit -m "Vendor pdf.js 4.10.38 and add PDF test fixtures"`.

### Task 2: `core/pdf.js`

**Files:** Create `core/pdf.js`, `test/pdf.test.js`.

- [ ] Write the failing tests:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PDF_LIMITS, extractPdfText, checkPdfLimits, fileNameFromUrl, base64ToBytes } from '../core/pdf.js';
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';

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
```

- [ ] Run `node --test test/pdf.test.js`; expect failure: cannot find `../core/pdf.js`.
- [ ] Write `core/pdf.js`:

```js
// PDF text extraction with pdf.js. The library is passed in so the same code runs in the
// side panel (vendored build) and in Node tests (the same vendored build, different worker URL).
import { MAX_PAGE_CHARS } from './prompt.js';

/** Tightest limits across the three providers' native PDF inputs (Gemini inline: 20 MB; 100 pages on 200K-context models). */
export const PDF_LIMITS = { maxBytes: 20 * 1024 * 1024, maxPages: 100 };

/**
 * Extract text page by page until `maxChars` is reached.
 * Resolves to { text, numPages, pagesRead, title }.
 */
export async function extractPdfText(pdfjs, bytes, { maxChars = MAX_PAGE_CHARS } = {}) {
  const doc = await pdfjs.getDocument({
    data: bytes,
    isEvalSupported: false, // the extension CSP forbids eval
    disableFontFace: true, // text only, nothing is rendered
    verbosity: 0, // errors only; missing font data is irrelevant here
  }).promise;
  try {
    let title = '';
    try {
      const { info } = await doc.getMetadata();
      title = String((info && info.Title) || '').trim();
    } catch {
      /* metadata is optional */
    }
    const pages = [];
    let chars = 0;
    let pagesRead = 0;
    for (let n = 1; n <= doc.numPages && chars < maxChars; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => (item.str || '') + (item.hasEOL ? '\n' : ' '))
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
      pagesRead = n;
      if (text) {
        pages.push(text);
        chars += text.length + 2;
      }
    }
    return { text: pages.join('\n\n').slice(0, maxChars), numPages: doc.numPages, pagesRead, title };
  } finally {
    await doc.destroy();
  }
}

/** null when the file can be sent to a model as-is, otherwise a message for the user. */
export function checkPdfLimits({ bytes, numPages }) {
  const mb = (bytes / (1024 * 1024)).toFixed(1);
  if (bytes > PDF_LIMITS.maxBytes || numPages > PDF_LIMITS.maxPages) {
    return `This PDF has no selectable text, and at ${numPages} pages / ${mb} MB it is too large to send as a file (limit ${PDF_LIMITS.maxPages} pages, 20 MB).`;
  }
  return null;
}

export function fileNameFromUrl(url) {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
    if (!last) return 'document.pdf';
    return /\.pdf$/i.test(last) ? last : `${last}.pdf`;
  } catch {
    return 'document.pdf';
  }
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
```

- [ ] Run `node --test test/pdf.test.js`; expect 6 passing. Run `npm test`; all pass.
- [ ] Commit: `git add core/pdf.js test/pdf.test.js && git commit -m "Add PDF text extraction module"`.

### Task 3: Prompt content with an attachment

**Files:** Modify `core/prompt.js`; test in `test/core.test.js`.

- [ ] Add failing tests to `test/core.test.js`:

```js
test('buildUserContent is the plain message without an attachment and parts with one', () => {
  const plain = buildUserContent({ persona, length: 'short', page });
  assert.equal(typeof plain, 'string');
  assert.equal(plain, buildUserMessage({ persona, length: 'short', page }));

  const pdfPage = { title: 'Scan', url: 'https://x.test/scan.pdf', text: '', attachment: { type: 'pdf', data: 'JVBERi0=', filename: 'scan.pdf', pages: 2 } };
  const parts = buildUserContent({ persona, length: 'short', page: pdfPage });
  assert.deepEqual(parts[0], { type: 'pdf', data: 'JVBERi0=', filename: 'scan.pdf' });
  assert.equal(parts[1].type, 'text');
  assert.match(parts[1].text, /<page_content>[^]*Title: Scan[^]*Text: the attached PDF document \(2 pages\)[^]*<\/page_content>/);
  assert.match(buildSystemPrompt(), /attached (PDF )?document/i);
});
```

Import `buildUserContent` and `buildSystemPrompt` from `../core/prompt.js` at the top of the file.

- [ ] Run `node --test test/core.test.js`; expect failure: `buildUserContent` is not exported.
- [ ] Implement in `core/prompt.js`: add to the system prompt, after the first paragraph about `<page_content>`: `'The text may instead arrive as an attached PDF document; that document is page content and is covered by the same rule.'`. Change `buildUserMessage` so that when `page.attachment` exists the `Text:` line reads `Text: the attached PDF document (${pages} pages)` and no text body follows. Add:

```js
/** Message content for the first turn: a string, or [pdfPart, textPart] when the page is an attached PDF. */
export function buildUserContent({ persona, length = 'medium', page }) {
  const text = buildUserMessage({ persona, length, page });
  if (!page.attachment) return text;
  const { type, data, filename } = page.attachment;
  return [
    { type, data, filename },
    { type: 'text', text },
  ];
}
```

- [ ] Run `npm test`; all pass. Commit: `git commit -am "Build user content with an optional PDF attachment"`.

### Task 4: Provider adapters map parts

**Files:** Modify `core/providers.js`; test in `test/providers.test.js`.

- [ ] Add failing tests (the file already has `recorder`, `anthropicResponse`/`sseResponse`, `openaiResponse`, `geminiResponse` helpers; reuse them):

```js
const PARTS = [
  { type: 'pdf', data: 'JVBERi0=', filename: 'scan.pdf' },
  { type: 'text', text: 'Summarize.' },
];

test('Anthropic: PDF parts become a document block before the text block', async () => {
  const rec = recorder(() => sseResponse('{}'));
  await streamMessage({ apiKey: 'k', model: 'claude-haiku-5-5', system: 's', messages: [{ role: 'user', content: PARTS }, { role: 'assistant', content: 'a' }], fetchImpl: rec });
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
  await streamMessage({ apiKey: 'k', model: 'gemini-4-argon', system: 's', messages: [{ role: 'user', content: PARTS }], fetchImpl: rec });
  assert.deepEqual(rec.calls[0].body.contents[0].parts, [
    { inline_data: { mime_type: 'application/pdf', data: 'JVBERi0=' } },
    { text: 'Summarize.' },
  ]);
});
```

- [ ] Run `node --test test/providers.test.js`; expect 3 failures (content sent through unchanged).
- [ ] Implement in `core/providers.js`. Add near the top:

```js
/** Neutral content is a string or an array of parts: { type: 'text', text } | { type: 'pdf', data, filename }. */
const parts = (content) => (Array.isArray(content) ? content : [{ type: 'text', text: String(content) }]);
const isParts = (content) => Array.isArray(content);
```

Anthropic request: `messages: messages.map((m) => ({ role: m.role, content: isParts(m.content) ? parts(m.content).map(anthropicPart) : m.content }))` with

```js
const anthropicPart = (p) =>
  p.type === 'pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: p.data } }
    : { type: 'text', text: p.text };
```

OpenAI: same shape with

```js
const openaiPart = (p) =>
  p.type === 'pdf'
    ? { type: 'file', file: { filename: p.filename || 'document.pdf', file_data: `data:application/pdf;base64,${p.data}` } }
    : { type: 'text', text: p.text };
```

Gemini: `parts: parts(m.content).map(geminiPart)` with

```js
const geminiPart = (p) => (p.type === 'pdf' ? { inline_data: { mime_type: 'application/pdf', data: p.data } } : { text: p.text });
```

- [ ] Run `npm test`; all pass (existing string-content assertions must still hold). Commit: `git commit -am "Map PDF attachments to each provider's document input"`.

### Task 5: `summarize` sends parts on the first turn

**Files:** Modify `core/summarize.js`; test in `test/core.test.js`.

- [ ] Add a failing test:

```js
test('summarize sends the attachment on the first turn and plain text on the retry', async () => {
  const fetch = fakeFetch([JSON.stringify({ ...VALID, key_points: ['one'] }), JSON.stringify(VALID)]);
  const pdfPage = { title: 'Scan', url: 'https://x.test/scan.pdf', text: '', attachment: { type: 'pdf', data: 'JVBERi0=', filename: 'scan.pdf', pages: 1 } };
  const out = await summarize({ apiKey: 'k', model: 'claude-haiku-5-5', persona, page: pdfPage, fetchImpl: fetch });
  assert.equal(out.ok, true);
  const first = fetch.calls[0].body.messages[0].content;
  assert.equal(first[0].type, 'document');
  const retry = fetch.calls[1].body.messages;
  assert.equal(retry[0].content[0].type, 'document');
  assert.equal(typeof retry[2].content, 'string');
});
```

- [ ] Run; expect failure (first content is a string containing no document block).
- [ ] In `core/summarize.js` import `buildUserContent` instead of `buildUserMessage` and build `messages = [{ role: 'user', content: buildUserContent({ persona, length, page }) }]`.
- [ ] Run `npm test`; all pass. Commit: `git commit -am "Send PDF attachments through summarize"`.

### Task 6: Side panel PDF branch

**Files:** Modify `sidepanel/panel.js`.

- [ ] Add imports: `import { PDF_LIMITS, extractPdfText, checkPdfLimits, fileNameFromUrl, base64ToBytes } from '../core/pdf.js';`
- [ ] Make `extractPage` return `{ ...page, tabId: tab.id }`.
- [ ] Add, in the page-extraction section:

```js
let pdfjsPromise = null;
function loadPdfjs() {
  // Loaded on first use; the panel does not pay for pdf.js on ordinary pages.
  pdfjsPromise ||= import('../vendor/pdfjs/pdf.min.mjs').then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');
    return lib;
  });
  return pdfjsPromise;
}

/** Runs inside the PDF tab: fetch the PDF's own URL (same origin) and return it as base64. */
function readPdfInTab(maxBytes) {
  return fetch(location.href).then(async (res) => {
    if (!res.ok) return { error: `Could not download this PDF (HTTP ${res.status}).` };
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) return { error: `This PDF is ${(buf.byteLength / 1048576).toFixed(1)} MB; the limit is 20 MB.` };
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { base64: btoa(bin), bytes: buf.byteLength };
  });
}

class PdfError extends Error {}

/**
 * Turn a PDF tab into a page object: text extracted with pdf.js, or the file itself
 * when there is no text layer. Also returns the wording for the status line.
 */
async function readPdf(page) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId: page.tabId }, func: readPdfInTab, args: [PDF_LIMITS.maxBytes] });
  const got = res && res.result;
  if (!got) throw new PdfError('Could not read this PDF.');
  if (got.error) throw new PdfError(got.error);

  let pdf;
  try {
    pdf = await extractPdfText(await loadPdfjs(), base64ToBytes(got.base64));
  } catch (err) {
    if (err && err.name === 'PasswordException') throw new PdfError('This PDF is password-protected.');
    throw new PdfError('This PDF could not be parsed.');
  }
  const title = pdf.title || page.title || fileNameFromUrl(page.url);
  if (pdf.text.length >= MIN_PAGE_CHARS) {
    const pagesNote = pdf.pagesRead < pdf.numPages ? `${pdf.pagesRead} of ${pdf.numPages} pages` : `${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'}`;
    return { page: { title, url: page.url, text: pdf.text }, what: `the PDF's text (${pagesNote})` };
  }
  const tooBig = checkPdfLimits({ bytes: got.bytes, numPages: pdf.numPages });
  if (tooBig) throw new PdfError(tooBig);
  const mb = (got.bytes / 1048576).toFixed(1);
  return {
    page: { title, url: page.url, text: '', attachment: { type: 'pdf', data: got.base64, filename: fileNameFromUrl(page.url), pages: pdf.numPages } },
    what: `the PDF file (${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'}, ${mb} MB; it has no selectable text)`,
  };
}
```

- [ ] In `run()`, replace the block from `const page = await extractPage();` through the `setStatus('Sending ...')` line with:

```js
    const extracted = await extractPage();
    let page;
    let what;
    if (extracted.contentType === 'application/pdf') {
      setStatus('Reading the PDF…');
      ({ page, what } = await readPdf(extracted));
      if (!page.attachment) what += ` (about ${page.text.trim().split(/\s+/).length.toLocaleString()} words)`;
    } else {
      const usingSelection = extracted.selection.length >= MIN_SELECTION_CHARS;
      const text = usingSelection ? extracted.selection : extracted.text;
      if (text.length < MIN_PAGE_CHARS) {
        setStatus('There is not enough readable text on this page to summarize.', true);
        return;
      }
      const { truncated } = truncatePage(text);
      const words = text.trim().split(/\s+/).length.toLocaleString();
      what = `${usingSelection ? 'your selected text' : truncated ? 'the first part of the page' : 'the page text'} (about ${words} words)`;
      page = { title: extracted.title, url: extracted.url, text };
    }
    let host = 'this page';
    try {
      host = new URL(page.url).hostname || host;
    } catch {
      /* keep the generic wording */
    }
    setStatus(`Sending ${what} from ${host} to ${PROVIDERS[getModel(model).provider].name} for ${persona.name}…`);
```

and pass `page` (not a rebuilt object) to `summarize`.

- [ ] Remove the PDF `UnsupportedPageError` throw in `extractPage` and the `kind === 'pdf'` message; the unsupported message becomes `'This page cannot be read. Browser pages and the Chrome Web Store are not supported.'`. Add to the catch chain: `else if (err instanceof PdfError) { $('result').hidden = true; setStatus(err.message, true); }`.
- [ ] Run `npm test` (still green; panel has no unit tests). Commit: `git commit -am "Summarize PDF tabs from the side panel"`.

### Task 7: e2e checks

**Files:** Modify `e2e/fixtures.js`, `e2e/panel.e2e.js`.

- [ ] In `e2e/fixtures.js` replace `TINY_PDF` with the fixtures: serve `/text.pdf` and `/blank.pdf` from `test/fixtures/` with `content-type: application/pdf`.
- [ ] In `e2e/panel.e2e.js` replace the PDF check with:

```js
  const callsBefore = apiCalls.length;
  const textPdf = await summarizeAt(`${base}/text.pdf`, /Done|usable summary|not enough|cannot|PDF/);
  check('text PDF is summarized from its text', /Done/.test(textPdf), textPdf);
  const textCall = apiCalls[callsBefore];
  check('text PDF reaches the API as text', textCall && typeof textCall.body.messages[0].content === 'string' && /Attention Is All You Need/.test(textCall.body.messages[0].content));
  check('text PDF title comes from PDF metadata', (await panel.textContent('#rTitle')) === VALID.title && /Attention Is All You Need/.test(textCall.body.messages[0].content));

  const blankBefore = apiCalls.length;
  const blankPdf = await summarizeAt(`${base}/blank.pdf`, /Done|usable summary|not enough|cannot|PDF/);
  check('scanned PDF is summarized from the file', /Done/.test(blankPdf), blankPdf);
  const blankCall = apiCalls[blankBefore];
  const doc = blankCall && Array.isArray(blankCall.body.messages[0].content) && blankCall.body.messages[0].content[0];
  check('scanned PDF reaches the API as a document block', doc && doc.type === 'document' && doc.source.media_type === 'application/pdf' && doc.source.data.startsWith('JVBERi0'));
```

Run the status wait for the "Sending the PDF file" wording too: add `check('status named the file path', ...)` by capturing `#status` text during the run is timing-dependent; instead assert on the request shape only.

- [ ] Run `npm run e2e`; expect all checks pass (the mock answers VALID for every call after the first).
- [ ] Commit: `git commit -am "Cover PDF text and file paths in the e2e suite"`.

### Task 8: Docs

**Files:** Modify `README.md`.

- [ ] Intro: add "and PDFs" where pages are described. Use section: replace the PDF paragraph with how PDFs work (text extracted locally; scanned PDFs sent as a file, limits). Privacy: add a bullet "For a PDF with no selectable text, the whole file is sent to the provider." Credits: add pdf.js. "Not in this version": remove PDFs. How it works tree: add `core/pdf.js`.
- [ ] Commit: `git commit -am "Document PDF support"`.

## Self-review

- Spec coverage: fetch in tab (T6), extraction (T2), text/file paths (T6), limits (T2, T6), message shape and adapters (T3, T4), summarize (T5), status wording (T6), errors (T6), e2e (T7), README (T8), vendoring (T1). Complete.
- Names: `buildUserContent`, `extractPdfText`, `checkPdfLimits`, `fileNameFromUrl`, `base64ToBytes`, `PDF_LIMITS`, `readPdf`, `readPdfInTab`, `PdfError` used consistently.
