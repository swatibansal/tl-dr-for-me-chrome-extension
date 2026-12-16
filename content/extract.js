// Injected on demand (never automatically) after vendor/Readability.js.
// The value of the last expression is returned to the side panel.
(() => {
  const tidy = (s) =>
    String(s || '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

  let article = null;
  try {
    // Readability mutates the document it is given, so work on a copy.
    article = new Readability(document.cloneNode(true)).parse();
  } catch {
    article = null;
  }

  const readable = tidy(article && article.textContent);
  const fallback = tidy(document.body ? document.body.innerText : '');
  // Readability can come back nearly empty on app-like pages; use visible text instead.
  const useReadable = readable.length >= 400 || readable.length >= fallback.length;

  return {
    // Chrome's PDF viewer is a document with no readable text; the panel checks this.
    contentType: document.contentType || '',
    title: (article && article.title) || document.title || '',
    url: location.href,
    text: useReadable ? readable : fallback,
    selection: tidy(String(window.getSelection() || '')),
  };
})();
