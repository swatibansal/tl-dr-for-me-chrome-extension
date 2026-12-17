// Saved summaries. Pure functions over a list kept in chrome.storage.local by the panel.
// An entry holds what is needed to show the summary again; the page text is never stored.

export const HISTORY_MAX = 200;

function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function entryFrom({ summary, meta = {}, thread = [], now = Date.now() }) {
  let host = '';
  try {
    host = new URL(meta.url).hostname;
  } catch {
    /* no URL, no host */
  }
  return {
    id: `${now.toString(36)}-${hash(`${meta.url || ''}|${summary.title}`)}`,
    at: now,
    title: summary.title,
    url: meta.url || '',
    host,
    persona: meta.persona || '',
    model: meta.model || '',
    language: meta.language || 'auto',
    summary,
    thread: thread.map((t) => ({ question: t.question, answer: t.answer })),
  };
}

/** Newest first; an entry with the same id replaces the old one; the list is capped. */
export function addEntry(list, entry, max = HISTORY_MAX) {
  return [entry, ...(list || []).filter((e) => e.id !== entry.id)].slice(0, max);
}

/** Case-insensitive substring search over everything a user might remember about a summary. */
export function searchEntries(list, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return list || [];
  return (list || []).filter((e) => {
    const s = e.summary || {};
    const parts = [
      e.title,
      e.url,
      e.persona,
      s.tldr,
      ...(s.key_points || []).map((p) => (typeof p === 'string' ? p : p && p.point)),
      ...(s.glossary || []).flatMap((g) => [g.term, g.definition]),
      ...(s.questions || []),
      ...(e.thread || []).flatMap((t) => [t.question, t.answer]),
    ];
    return parts.join('\n').toLowerCase().includes(q);
  });
}
