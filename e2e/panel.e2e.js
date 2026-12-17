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
import { startFixtures } from './fixtures.js';
import { stageExtension, extensionWorker, sseBody, isAnswerRequest, VALID_SUMMARY as VALID } from './stage.js';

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
  const sw = await extensionWorker(ctx);
  const extId = new URL(sw.url()).host;

  const apiCalls = [];
  await ctx.route('https://api.anthropic.com/v1/messages', async (route) => {
    const body = JSON.parse(route.request().postData());
    apiCalls.push({ headers: route.request().headers(), body });
    // First reply breaks the schema so the retry path is exercised; the second is valid.
    // Follow-up questions (recognised by their system prompt) get an answer object.
    const isAnswer = isAnswerRequest('anthropic', body);
    const reply = isAnswer
      ? { answer: `Alert when lag keeps growing for several minutes. (${apiCalls.length})` }
      : apiCalls.length === 1
        ? { ...VALID, key_points: [{ point: 'only one', quote: '' }] }
        : VALID;
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sseBody('anthropic', JSON.stringify(reply)) });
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

  // Sources: points with a quote get a button; clicking highlights the passage in the article tab
  check('points with quotes have source buttons', (await panel.$$('#rPoints li .source')).length === 2);
  await panel.click('#rPoints li .source');
  await panel.waitForTimeout(800);
  check('source click shows the quote', await panel.isVisible('#rPoints li .quote'));
  const highlighted = await site.evaluate(() => !!(window.CSS && CSS.highlights && CSS.highlights.has('tldr-for-me-source')));
  check('source click highlights the passage on the page', highlighted, await status());
  check('status reports the highlight', /highlighted/i.test(await status()), await status());

  // Follow-up questions: a suggested question, then a typed one
  const answerCallsBefore = apiCalls.length;
  await panel.click('#rQuestions .ask');
  const answered = await waitStatus(/Answered|usable answer|error/i);
  check('clicking a suggested question gets an answer', /^Answered\./.test(answered), answered);
  check('thread shows the question and the streamed answer', (await panel.textContent('#thread .turn .q')) === VALID.questions[0] && /Alert when lag keeps growing/.test(await panel.textContent('#thread .turn .a')));
  const answerCall = apiCalls[answerCallsBefore];
  check('answer request carries the page as data and the question', !!answerCall && /<page_content>[^]*Consumer lag[^]*<\/page_content>[^]*Question: /.test(answerCall.body.messages[0].content));
  await panel.fill('#askInput', 'Is this bad?');
  await panel.click('#askGo');
  await waitStatus(/Answered|usable answer|error/i);
  check('a typed question adds a second turn with the earlier turn as context', (await panel.$$('#thread .turn')).length === 2 && /Earlier question: /.test(apiCalls.at(-1).body.messages[0].content));

  // Exports
  const [download] = await Promise.all([panel.waitForEvent('download', { timeout: 5000 }).catch(() => null), panel.click('#download')]);
  check('markdown download offered', !!download && download.suggestedFilename().endsWith('.md'), download?.suggestedFilename());
  const [printPage] = await Promise.all([ctx.waitForEvent('page'), panel.click('#pdf')]);
  await printPage.waitForLoadState('load');
  await printPage.waitForTimeout(500);
  check('print view renders the title', (await printPage.textContent('h1')) === VALID.title);
  const printPoint = await printPage.textContent('#doc ul li');
  check('print view renders the key point text and its quote, not the object', printPoint.includes(VALID.key_points[0].point) && printPoint.includes(VALID.key_points[0].quote), printPoint);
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
  await panel.selectOption('#language', 'hi');
  const textBefore = apiCalls.length;
  const textPdf = await summarizeAt(`${base}/text.pdf`, /Done|usable summary|not enough|cannot|PDF/);
  check('chosen output language is in the request', /^Output language: Hindi\.$/m.test(apiCalls[textBefore]?.body.messages[0].content || ''));
  await panel.selectOption('#language', 'auto');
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

  // Blocked site: nothing is injected or sent
  const blockedBefore = apiCalls.length;
  await pointAt(siteTabId, 'https://mail.google.com/mail/u/0/#inbox');
  await panel.click('#go');
  await panel.waitForTimeout(400);
  check('a blocked site is refused before anything is read', /blocked list/.test(await status()) && apiCalls.length === blockedBefore, await status());

  // Context-menu path: the service worker leaves a pending run, the panel picks it up
  await site.goto(`${base}/article`);
  await pointAt(siteTabId, `${base}/article`);
  await panel.evaluate(() => { document.getElementById('status').textContent = ''; });
  await sw.evaluate((tabId) => chrome.storage.session.set({ pendingRun: { tabId, personaId: 'manager', at: Date.now() } }), siteTabId);
  const pending = await waitStatus(/Done|usable summary|not enough|cannot/);
  const selectedReader = await panel.textContent('.chip .pick[aria-checked="true"]');
  check('a pending run from the context menu summarizes with that reader', /Done/.test(pending) && selectedReader === 'Manager', `${pending} / ${selectedReader}`);

  // History: saved, searchable, reopenable
  await panel.click('#historyToggle');
  await panel.waitForTimeout(200);
  const savedCount = (await panel.$$('#historyList li')).length;
  check('summaries were saved to history', savedCount >= 3, String(savedCount));
  await panel.fill('#historySearch', 'text.pdf'); // entries are titled by the model, so search by URL
  await panel.waitForTimeout(200);
  check('history search narrows the list', (await panel.$$('#historyList li')).length === 1, String((await panel.$$('#historyList li')).length));
  await panel.fill('#historySearch', '');
  await panel.waitForTimeout(200);
  await panel.click('#historyList li .open');
  await panel.waitForTimeout(200);
  check('opening a history entry shows it', !(await panel.isVisible('#history')) && /Opened from history/.test(await status()) && (await panel.textContent('#rTitle')) === VALID.title, await status());
  await panel.fill('#askInput', 'Why?');
  await panel.click('#askGo');
  await panel.waitForTimeout(200);
  check('questions on a history entry explain that the page is needed', /summarize it again/.test(await status()), await status());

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
