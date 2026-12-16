# PDF summarization

Date: 2026-12-16. Status: approved.

## Goal

Summarize PDF tabs the same way as web pages. Today a PDF tab is reported as unsupported
because Chrome's PDF viewer exposes no document text to the content script.

## Approach

Two paths, chosen automatically:

1. **Text path.** The PDF's bytes are fetched from inside the tab and parsed with a vendored
   pdf.js. The extracted text flows through the unchanged prompt, validation, retry, cost and
   export pipeline, for all three providers.
2. **File path (scanned PDFs).** If the extracted text is shorter than the existing
   200-character minimum, the PDF file itself is sent to the model as a native document input.

Out of scope: OCR, `file://` PDFs, password-protected PDFs, page selection.

## Data flow

1. `content/extract.js` (unchanged) reports `contentType: 'application/pdf'`.
2. The panel injects a function into the same tab that fetches `location.href` (same origin,
   so the extension's `connect-src` stays limited to the three API hosts), rejects files over
   20 MB, and returns the bytes as base64.
3. `core/pdf.js` parses the bytes with pdf.js, reads the document title from PDF metadata,
   and extracts page text in order until the existing `MAX_PAGE_CHARS` cap is reached.
4. If `text.length >= 200`: the page object is `{ title, url, text }` and the status line says
   "Sending the PDF's text (about N words, X of Y pages) from host to Provider".
5. Otherwise the page object carries `attachment: { type: 'pdf', data, filename, pages }`.
   Limits: 20 MB and 100 pages (the tightest across providers: Gemini inline 20 MB; OpenAI and
   Anthropic 100 pages on 200K-context models). Over the limit: a clear message, no request.
   The status line says "Sending the PDF file (Y pages, M MB) from host to Provider".

## Message shape

The neutral message `content` becomes `string | Part[]` where a part is
`{ type: 'text', text }` or `{ type: 'pdf', data, filename }`. Adapters map parts:

| Provider | PDF part |
| --- | --- |
| Anthropic | `{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }` |
| OpenAI | `{ type: 'file', file: { filename, file_data: 'data:application/pdf;base64,<data>' } }` |
| Gemini | `{ inline_data: { mime_type: 'application/pdf', data } }` |

String content is sent exactly as before. The PDF part comes first, the text part second. The
text part is the usual user message; inside `<page_content>` the `Text:` line says the text is
the attached PDF document. The system prompt gains one sentence saying an attached document is
page content too. The retry turn is unchanged (strings).

## Code changes

- `vendor/pdfjs/`: `pdf.min.mjs`, `pdf.worker.min.mjs` and LICENSE from pdfjs-dist 4.10.38
  (Apache 2.0). Loaded on demand with a dynamic import; worker from `chrome.runtime.getURL`.
  `isEvalSupported: false` so the extension CSP holds.
- `core/pdf.js`: `extractPdfText(pdfjs, bytes, { maxChars })`, `checkPdfLimits`,
  `fileNameFromUrl`, `base64ToBytes`, `PDF_LIMITS`. No browser dependencies beyond pdf.js.
- `core/prompt.js`: `buildUserContent` returns a string, or `[pdfPart, textPart]` when the page
  has an attachment. `core/summarize.js` uses it for the first turn.
- `core/providers.js`: each adapter converts `Part[]` content.
- `sidepanel/panel.js`: PDF branch in `run()`; "PDFs are not supported" messages removed.
- README: PDFs supported, privacy note for the file path, pdf.js credit, e2e notes.

## Errors

- Fetch from the tab fails: "Could not download this PDF (HTTP n)."
- pdf.js password error: "This PDF is password-protected."
- Scanned and over limits: "This PDF has no selectable text, and at N pages / M MB it is too
  large to send as a file (limit 100 pages, 20 MB)."

## Testing

- Node unit tests: extraction (text, line breaks, page count, early stop at `maxChars`, blank
  PDF), limits, filename, prompt content with attachment, all three adapter mappings, and
  `summarize` sending array content on the first turn and strings on the retry.
- e2e: a text PDF must reach the mocked API as text containing the PDF's words; a blank PDF
  must arrive as a document block whose base64 data starts with `JVBERi0`.
