// Finds where a quote sits inside a page's text. A classic script (no exports) because it is
// injected into pages before content/highlight.js; test/passage.test.js loads it the same way.
//
// findPassage(text, quote) -> { start, end, mode } with indexes into `text`, or null.
// Matching ignores case and whitespace differences. When the whole quote is not found (the
// model paraphrased the end), the first 8 words are tried, then the first 5.

function findPassage(text, quote) {
  const haystack = normalizeWithMap(String(text || ''));
  const needleAll = normalizeWithMap(String(quote || '')).s.trim();
  const words = needleAll.split(' ').filter(Boolean);
  if (needleAll.length < 12 || words.length < 2) return null;

  const candidates = [[needleAll, 'exact']];
  if (words.length > 8) candidates.push([words.slice(0, 8).join(' '), 'prefix']);
  if (words.length > 5) candidates.push([words.slice(0, 5).join(' '), 'prefix']);
  for (const [needle, mode] of candidates) {
    if (needle.length < 12) continue;
    const i = haystack.s.indexOf(needle);
    if (i !== -1) return { start: haystack.map[i], end: haystack.map[i + needle.length - 1] + 1, mode };
  }
  return null;
}

/** Lowercase, collapse whitespace; `map[i]` is the index in the original of normalized char i. */
function normalizeWithMap(str) {
  let s = '';
  const map = [];
  let prevSpace = true; // drops leading whitespace
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (/\s/.test(c)) {
      if (prevSpace) continue;
      s += ' ';
      map.push(i);
      prevSpace = true;
    } else {
      const lower = c.toLowerCase();
      s += lower.length === 1 ? lower : c;
      map.push(i);
      prevSpace = false;
    }
  }
  return { s, map };
}
