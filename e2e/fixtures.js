// Local pages for the end-to-end run: the eval fixtures as plain articles, plus layouts
// that are awkward for extraction (iframe, shadow DOM, hidden text, late render, PDF).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'eval', 'fixtures');
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const paras = (text) => text.split(/\n\s*\n/).map((p) => `<p>${esc(p)}</p>`).join('');
const fixture = (name) => fs.readFileSync(path.join(FIX, `${name}.txt`), 'utf8');
const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head><body>${body}</body></html>`;

// PDF fixtures shared with the unit tests: text.pdf has a text layer, blank.pdf does not.
const PDFS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures');

const routes = {
  '/article': () => page('Consumer lag', `<nav><a href="/">Home</a></nav><main><article><h1>Understanding Consumer Lag in Kafka</h1>${paras(fixture('kafka-lag'))}</article></main><footer>© Example</footer>`),
  '/short': () => page('Library notice', `<main>${paras(fixture('short-notice'))}</main>`),
  '/iframe': () => page('Framed', `<h1>Shell</h1><iframe src="/article" style="width:100%;height:600px"></iframe>`),
  '/shadow': () => page('Shadow', `<h1>Shadow host page</h1><my-article></my-article><script>
      customElements.define('my-article', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(paras(fixture('sleep-claims')))}; } });
    </script>`),
  '/hidden': () => page('Hidden', `<div>Accept cookies</div><main style="display:none"><article>${paras(fixture('transit-budget'))}</article></main>`),
  '/late': () => page('Late', `<div id="root">Loading…</div><script>setTimeout(() => { document.getElementById('root').innerHTML = ${JSON.stringify(paras(fixture('huerto-es')))}; }, 3000);</script>`),
};

export function startFixtures(port = 0) {
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname === '/text.pdf' || pathname === '/blank.pdf') {
      res.setHeader('content-type', 'application/pdf');
      return res.end(fs.readFileSync(path.join(PDFS, pathname.slice(1))));
    }
    const route = routes[pathname];
    if (!route) {
      res.statusCode = 404;
      return res.end('not found');
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(route());
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, base: `http://localhost:${server.address().port}` })));
}
