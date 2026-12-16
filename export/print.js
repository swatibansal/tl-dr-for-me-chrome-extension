// Print view: renders the last summary as a clean document and opens the print
// dialog, where "Save as PDF" is a destination.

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

const { printJob } = await chrome.storage.session.get('printJob');

if (!printJob || !printJob.summary) {
  doc.append(el('p', 'Nothing to print. Create a summary in the side panel first.'));
} else {
  const { summary, meta = {} } = printJob;
  document.title = summary.title;
  doc.append(el('h1', summary.title));
  if (meta.persona) doc.append(el('p', `Summarized for: ${meta.persona}`, 'by'));
  doc.append(el('p', summary.tldr, 'tldr'));
  doc.append(el('h2', 'Key points'), list(summary.key_points));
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
