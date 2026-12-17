// Turn a validated summary into shareable formats. Pure functions, no DOM.

export function toMarkdown(summary, meta = {}) {
  const out = [`# ${summary.title}`, ''];
  if (meta.persona) out.push(`*Summarized for: ${meta.persona}*`, '');
  out.push(summary.tldr, '', '## Key points', '');
  for (const p of summary.key_points) {
    out.push(`- ${pointText(p)}`);
    if (quoteText(p)) out.push(`  > ${quoteText(p)}`);
  }
  if (summary.glossary.length) {
    out.push('', '## Glossary', '');
    for (const g of summary.glossary) out.push(`- **${g.term}:** ${g.definition}`);
  }
  if (summary.questions.length) {
    out.push('', '## Questions to explore', '');
    for (const q of summary.questions) out.push(`- ${q}`);
  }
  if (meta.thread && meta.thread.length) {
    out.push('', '## Follow-up', '');
    for (const t of meta.thread) out.push(`**Q: ${t.question}**`, '', t.answer, '');
  }
  if (meta.url) out.push('', `Source: ${meta.url}`);
  return out.join('\n') + '\n';
}

export function toPlainText(summary, meta = {}) {
  const out = [summary.title, ''];
  if (meta.persona) out.push(`Summarized for: ${meta.persona}`, '');
  out.push(summary.tldr, '', 'Key points:');
  for (const p of summary.key_points) out.push(`  - ${pointText(p)}`);
  if (summary.glossary.length) {
    out.push('', 'Glossary:');
    for (const g of summary.glossary) out.push(`  - ${g.term}: ${g.definition}`);
  }
  if (summary.questions.length) {
    out.push('', 'Questions to explore:');
    for (const q of summary.questions) out.push(`  - ${q}`);
  }
  if (meta.thread && meta.thread.length) {
    out.push('', 'Follow-up:');
    for (const t of meta.thread) out.push(`  Q: ${t.question}`, `  A: ${t.answer}`, '');
  }
  if (meta.url) out.push('', `Source: ${meta.url}`);
  return out.join('\n') + '\n';
}

// Key points are { point, quote } objects; older saved summaries may still hold strings.
export const pointText = (p) => (typeof p === 'string' ? p : String((p && p.point) || ''));
export const quoteText = (p) => (typeof p === 'string' ? '' : String((p && p.quote) || '').trim());

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

/** HTML fragment for rich-text clipboard, so it pastes formatted into Gmail, Docs or Slack. */
export function toHtml(summary, meta = {}) {
  const li = (items) => items.map((i) => `<li>${i}</li>`).join('');
  let html = `<h1>${esc(summary.title)}</h1>`;
  if (meta.persona) html += `<p><em>Summarized for: ${esc(meta.persona)}</em></p>`;
  const points = summary.key_points.map((p) => esc(pointText(p)) + (quoteText(p) ? `<br><small>“${esc(quoteText(p))}”</small>` : ''));
  html += `<p>${esc(summary.tldr)}</p><h2>Key points</h2><ul>${li(points)}</ul>`;
  if (summary.glossary.length) {
    html += `<h2>Glossary</h2><ul>${li(
      summary.glossary.map((g) => `<strong>${esc(g.term)}:</strong> ${esc(g.definition)}`),
    )}</ul>`;
  }
  if (summary.questions.length) {
    html += `<h2>Questions to explore</h2><ul>${li(summary.questions.map(esc))}</ul>`;
  }
  if (meta.thread && meta.thread.length) {
    html += '<h2>Follow-up</h2>';
    for (const t of meta.thread) html += `<p><strong>Q: ${esc(t.question)}</strong></p><p>${esc(t.answer)}</p>`;
  }
  if (/^https?:\/\//i.test(meta.url || '')) {
    html += `<p>Source: <a href="${esc(meta.url)}">${esc(meta.url)}</a></p>`;
  }
  return html;
}

/** mailto: link with the summary as the body. Long bodies are trimmed to stay within URL limits. */
export function toMailto(summary, meta = {}) {
  let body = toPlainText(summary, meta);
  const MAX = 1800;
  if (body.length > MAX) body = body.slice(0, MAX) + '\n…(trimmed; paste the full summary from the clipboard)';
  return `mailto:?subject=${encodeURIComponent(summary.title)}&body=${encodeURIComponent(body)}`;
}

export function safeFilename(title) {
  const base = String(title || 'summary')
    .replace(/[^\p{L}\p{N} ._-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return base || 'summary';
}
