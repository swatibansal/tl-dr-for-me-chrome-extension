// PDF text extraction with pdf.js. The library is passed in so the same code runs in the
// side panel and in Node tests (both use the vendored build, with different worker URLs).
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
  if (bytes > PDF_LIMITS.maxBytes || numPages > PDF_LIMITS.maxPages) {
    const mb = (bytes / (1024 * 1024)).toFixed(1);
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
