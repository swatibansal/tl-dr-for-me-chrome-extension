// Generates the PDF fixtures used by test/pdf.test.js and the e2e suite.
// Run: node test/fixtures/make-pdfs.js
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
    pageIds.push(
      add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`),
    );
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
  fs.writeFileSync(
    path.join(here, 'text3.pdf'),
    makePdf([1, 2, 3].map((n) => [`Page ${n} heading`, ...Array.from({ length: 20 }, (_, i) => `Page ${n} line ${i + 1} of filler text for extraction.`)])),
  );
  fs.writeFileSync(path.join(here, 'blank.pdf'), makePdf([[]]));
  console.log('wrote text.pdf, text3.pdf, blank.pdf');
}
