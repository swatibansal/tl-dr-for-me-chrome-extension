// End-to-end run of the extension in a real Chromium with the Anthropic API mocked at the
// network layer. Not part of `npm test`: it needs a browser that can load unpacked
// extensions (the Chromium that ships with Playwright, or set PERSONA_CHROME).
//
//   npm install && npm run e2e
//
// The side panel is opened as an ordinary tab, so `chrome.tabs.query` is pointed at the
// article tab by hand; everything else (injection, prompt, streaming, validation, retry,
// rendering, export) is the extension's own code. The copy under test has all-sites host
// permission added, which the real extension gets through activeTab or the user's grant.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFixtures } from './fixtures.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VALID = {
  title: 'Consumer lag explained',
  tldr: 'Lag shows whether consumers keep up with producers.',
  key_points: ['Lag is a gap between offsets.', 'Watch the trend.', 'Rebalances pause work.'],
  glossary: [{ term: 'Offset', definition: 'Position of a message in a partition.' }],
  questions: ['How do I alert on lag?'],
};

function sse(text) {
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 900, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  ];
  for (let i = 0; i < text.length; i += 9) events.push({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 9) } });
  events.push({ type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 120 } }, { type: 'message_stop' });
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

/** Copy the extension to a temp dir with all-sites host permission (no toolbar click in automation). */
function stageExtension() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-ext-'));
  for (const entry of ['manifest.json', 'background.js', 'core', 'content', 'sidepanel', 'export', 'vendor', 'icons']) {
    fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
  }
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.host_permissions.push('http://*/*', 'https://*/*');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return dir;
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const { server, base } = await startFixtures();
const ext = stageExtension();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: process.env.PERSONA_CHROME || undefined,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--window-size=1000,800'],
});
try {
  await ctx.addInitScript(() => { window.print = () => { window.__printed = true; }; });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;

  const apiCalls = [];
  await ctx.route('https://api.anthropic.com/v1/messages', async (route) => {
    const body = JSON.parse(route.request().postData());
    apiCalls.push({ headers: route.request().headers(), body });
    // First reply breaks the schema so the retry path is exercised; the second is valid.
    const reply = apiCalls.length === 1 ? { ...VALID, key_points: ['only one'] } : VALID;
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse(JSON.stringify(reply)) });
  });

  const site = ctx.pages()[0] || (await ctx.newPage());
  await site.goto(`${base}/article`);
  const siteTabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, `${base}/article`);

  const panel = await ctx.newPage();
  const errors = [];
  panel.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  panel.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  await panel.goto(`chrome-extension://${extId}/sidepanel/panel.html`);
  await panel.waitForTimeout(300);
  const status = () => panel.textContent('#status');
  const waitStatus = async (re, ms = 15000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const s = await status();
      if (re.test(s)) return s;
      await panel.waitForTimeout(100);
    }
    return status();
  };
  // The real side panel resolves the active tab of its own window; here we point it by hand.
  const pointAt = (id, url) => panel.evaluate(([id, url]) => { chrome.tabs.query = async () => [{ id, url }]; }, [id, url]);
  const summarizeAt = async (url, re) => {
    await site.goto(url);
    await pointAt(siteTabId, url);
    await panel.click('#go');
    return waitStatus(re);
  };

  // Fresh install
  check('settings open with no key', await panel.isVisible('#settings'));
  check('model select disabled with hint', (await panel.isDisabled('#model')) && /Add an API key/.test(await panel.textContent('#model')));
  await panel.click('#go');
  check('Summarize without a key asks for one', /Add an API key/.test(await status()), await status());

  // Keys
  await panel.fill('#key-anthropic', 'sk-ant-test-1234');
  await panel.click('#keysForm button[type=submit]');
  await panel.waitForTimeout(200);
  check('key status after save', /Saved\. 1 provider ready/.test(await panel.textContent('#keyStatus')), await panel.textContent('#keyStatus'));
  const options = await panel.$$eval('#model option', (os) => os.map((o) => o.value));
  check('three Claude models listed', options.length === 3 && options.every((o) => o.startsWith('claude-')), options.join(','));
  check('default model is Haiku', (await panel.inputValue('#model')) === 'claude-haiku-5-5', await panel.inputValue('#model'));
  const storage = await panel.evaluate(async () => ({ local: await chrome.storage.local.get(['keys']), session: await chrome.storage.session.get('keys') }));
  check('key held in session storage only', storage.local.keys === undefined && storage.session.keys?.anthropic === 'sk-ant-test-1234', JSON.stringify(storage));
  check('saved key is masked in the field', /ends in 1234/.test(await panel.getAttribute('#key-anthropic', 'placeholder')) && (await panel.inputValue('#key-anthropic')) === '');
  await panel.waitForTimeout(1000);
  check('settings close after save', !(await panel.isVisible('#settings')));

  // Happy path with one retry
  const done = await summarizeAt(`${base}/article`, /Done|usable summary|not enough|cannot|PDF/);
  check('summary completes after one retry', /Done \(needed one retry\)/.test(done), done);
  check('two API calls made', apiCalls.length === 2, String(apiCalls.length));
  if (apiCalls[0]) {
    const { headers: h, body: b } = apiCalls[0];
    check('key sent in a header', h['x-api-key'] === 'sk-ant-test-1234' && h['anthropic-dangerous-direct-browser-access'] === 'true');
    check('request streams the selected model', b.stream === true && b.model === 'claude-haiku-5-5');
    check('page text wrapped as data', /page_content/.test(b.messages[0].content) && /Consumer lag/i.test(b.messages[0].content));
  }
  if (apiCalls[1]) {
    const msgs = apiCalls[1].body.messages;
    check('retry carries the validation error', msgs.length === 3 && /key_points: expected at least 3 items/.test(msgs[2].content), msgs.map((m) => m.role).join('>'));
  }
  check('title rendered', (await panel.textContent('#rTitle')) === VALID.title);
  check('three key points rendered', (await panel.$$('#rPoints li')).length === 3);
  check('glossary rendered', (await panel.textContent('#rGlossary')).includes('Offset'));
  check('exports visible', await panel.isVisible('#exports'));
  check('meta shows model, tokens across both attempts, cost', /Claude Haiku 5\.5 · .* s · 1,800 in \/ 240 out tokens · \$/.test(await panel.textContent('#meta')), await panel.textContent('#meta'));

  // Exports
  const [download] = await Promise.all([panel.waitForEvent('download', { timeout: 5000 }).catch(() => null), panel.click('#download')]);
  check('markdown download offered', !!download && download.suggestedFilename().endsWith('.md'), download?.suggestedFilename());
  const [printPage] = await Promise.all([ctx.waitForEvent('page'), panel.click('#pdf')]);
  await printPage.waitForLoadState('load');
  await printPage.waitForTimeout(500);
  check('print view renders the title', (await printPage.textContent('h1')) === VALID.title);
  check('print view opens the print dialog', await printPage.evaluate(() => window.__printed === true));
  await printPage.close();

  // Pages that cannot be summarized
  await pointAt(siteTabId, 'chrome://extensions/');
  await panel.click('#go');
  await panel.waitForTimeout(300);
  check('browser page is rejected', /cannot be read/.test(await status()), await status());
  const framed = await summarizeAt(`${base}/iframe`, /not enough|Done|cannot/);
  check('iframe-only page reports not enough text', /not enough readable text/.test(framed), framed);

  // PDFs: text layer -> extracted text; no text layer -> the file itself as a document block
  const textBefore = apiCalls.length;
  const textPdf = await summarizeAt(`${base}/text.pdf`, /Done|usable summary|not enough|cannot|PDF/);
  check('text PDF is summarized', /Done/.test(textPdf), textPdf);
  const textCall = apiCalls[textBefore];
  const textContent = textCall && textCall.body.messages[0].content;
  check('text PDF reaches the API as extracted text', typeof textContent === 'string' && /Attention Is All You Need[^]*Transformer/.test(textContent));
  check('text PDF title comes from PDF metadata', typeof textContent === 'string' && /Title: Attention Is All You Need/.test(textContent));

  const blankBefore = apiCalls.length;
  const blankPdf = await summarizeAt(`${base}/blank.pdf`, /Done|usable summary|not enough|cannot|PDF/);
  check('scanned PDF is summarized from the file', /Done/.test(blankPdf), blankPdf);
  const blankCall = apiCalls[blankBefore];
  const doc = blankCall && Array.isArray(blankCall.body.messages[0].content) && blankCall.body.messages[0].content[0];
  check('scanned PDF reaches the API as a document block', !!doc && doc.type === 'document' && doc.source.media_type === 'application/pdf' && doc.source.data.startsWith('JVBERi0'), doc && doc.type);
  check('scanned PDF text block names the attachment', !!blankCall && /Text: the attached PDF document \(1 page\)/.test(blankCall.body.messages[0].content[1].text));

  // Key removal
  await panel.click('#settingsToggle');
  await panel.click('#remove-anthropic');
  await panel.waitForTimeout(200);
  check('removing the key disables the model list', await panel.isDisabled('#model'));

  check('no console or page errors', errors.length === 0, errors.join(' | '));
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(profile, { recursive: true, force: true });
  fs.rmSync(ext, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
