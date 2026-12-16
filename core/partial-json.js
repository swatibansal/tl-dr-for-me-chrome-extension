// Best-effort parser for JSON that is still streaming in. It closes whatever is
// open and, if that does not parse, backs up to the last complete element.
// Used only for live rendering; the final reply always goes through strict validation.

export function parsePartialJson(text) {
  const startIdx = String(text || '').indexOf('{');
  if (startIdx === -1) return null;
  const s = text.slice(startIdx);

  const stack = []; // '}' or ']' for each open container
  const cuts = []; // { at, closers } positions we can safely truncate to
  let inStr = false;
  let esc = false;

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') {
      stack.push(c === '{' ? '}' : ']');
      cuts.push({ at: i + 1, closers: closersOf(stack) });
    } else if (c === '}' || c === ']') {
      stack.pop();
      if (stack.length === 0) {
        // Top-level object finished; ignore anything after it.
        return tryParse(s.slice(0, i + 1));
      }
    } else if (c === ',') {
      cuts.push({ at: i, closers: closersOf(stack) });
    }
  }

  // 1. Optimistic: close the open string (if it is a value) and all containers.
  let head = s;
  if (inStr) head = (esc ? head.slice(0, -1) : head) + '"';
  const optimistic = tryParse(head + closersOf(stack));
  if (optimistic) return optimistic;

  // 2. Back up to the most recent safe cut points.
  for (let k = cuts.length - 1; k >= 0 && k >= cuts.length - 6; k--) {
    const candidate = tryParse(s.slice(0, cuts[k].at) + cuts[k].closers);
    if (candidate) return candidate;
  }
  return null;
}

function closersOf(stack) {
  return stack.slice().reverse().join('');
}

function tryParse(str) {
  try {
    const v = JSON.parse(str);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}
