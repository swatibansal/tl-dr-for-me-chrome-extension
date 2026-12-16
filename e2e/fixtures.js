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

// The smallest PDF Chrome's viewer will open: one empty page, no text layer.
const TINY_PDF = [
  '%PDF-1.4',
  '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
  '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
  '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >> endobj',
  'trailer << /Root 1 0 R >>',
  '%%EOF',
].join('\n');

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
    if (pathname === '/doc.pdf') {
      res.setHeader('content-type', 'application/pdf');
      return res.end(TINY_PDF);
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
