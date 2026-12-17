// Print view: renders the last summary as a clean document and opens the print
// dialog, where "Save as PDF" is a destination.

import { pointText, quoteText } from '../core/export.js';

const doc = document.getElementById('doc');

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function list(items) {
  const ul = el('ul');
  for (const i of items) ul.append(el('li', i));
  return ul;
}

/** Key points carry a quote from the page; show it under the point. */
function points(items) {
  const ul = el('ul');
  for (const p of items) {
    const li = el('li', pointText(p));
    const quote = quoteText(p);
    if (quote) li.append(el('small', `\u201c${quote}\u201d`, 'quote'));
    ul.append(li);
  }
  return ul;
}

const { printJob } = await chrome.storage.session.get('printJob');

if (!printJob || !printJob.summary) {
  doc.append(el('p', 'Nothing to print. Create a summary in the side panel first.'));
} else {
  const { summary, meta = {} } = printJob;
  document.title = summary.title;
  doc.append(el('h1', summary.title));
  if (meta.persona) doc.append(el('p', `Summarized for: ${meta.persona}`, 'by'));
  doc.append(el('p', summary.tldr, 'tldr'));
  doc.append(el('h2', 'Key points'), points(summary.key_points));
  if (summary.glossary.length) {
    const dl = el('dl');
    for (const g of summary.glossary) dl.append(el('dt', g.term), el('dd', g.definition));
    doc.append(el('h2', 'Glossary'), dl);
  }
  if (summary.questions.length) doc.append(el('h2', 'Questions to explore'), list(summary.questions));
  if (meta.url) doc.append(el('p', `Source: ${meta.url}`, 'src'));
  setTimeout(() => window.print(), 250);
}

document.getElementById('print').addEventListener('click', () => window.print());
