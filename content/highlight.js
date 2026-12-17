// Injected after content/find-passage.js when the user clicks a key point's source. Reads the
// quote left in this isolated world by the panel, finds it in the page text, highlights it with
// the CSS Custom Highlight API (selection as a fallback) and scrolls it into view.
// The value of this expression is returned to the panel.
(() => {
  const NAME = 'persona-summarizer-source';
  const quote = String(window.__personaSummarizerQuote || '');
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|SVG)$/;

  const nodes = [];
  let text = '';
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || SKIP.test(parent.tagName) || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push({ node, start: text.length });
    text += node.nodeValue + ' ';
  }

  const clear = () => {
    if (window.CSS && CSS.highlights) CSS.highlights.delete(NAME);
  };
  const hit = nodes.length ? findPassage(text, quote) : null;
  if (!hit) {
    clear();
    return { found: false };
  }

  // Map an offset in the joined text back to a text node and an offset inside it.
  const locate = (offset) => {
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (nodes[i].start <= offset) {
        return { node: nodes[i].node, offset: Math.min(offset - nodes[i].start, nodes[i].node.nodeValue.length) };
      }
    }
    return { node: nodes[0].node, offset: 0 };
  };
  const start = locate(hit.start);
  const end = locate(hit.end);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);

  if (window.CSS && CSS.highlights && typeof Highlight === 'function') {
    if (!document.getElementById('persona-summarizer-style')) {
      const style = document.createElement('style');
      style.id = 'persona-summarizer-style';
      style.textContent = `::highlight(${NAME}) { background: #ffe36e; color: #1f1d1a; }`;
      document.documentElement.append(style);
    }
    CSS.highlights.set(NAME, new Highlight(range));
  } else {
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  (start.node.parentElement || document.body).scrollIntoView({ block: 'center', behavior: 'smooth' });
  return { found: true, mode: hit.mode };
})();
