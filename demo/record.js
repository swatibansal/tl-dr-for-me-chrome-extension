// Records the demo video: the extension running in Chromium against real arXiv and Wikipedia
// pages, with the side panel shown in a window beside the page (automation cannot open
// Chrome's real side panel). Two page recordings are composed side by side with captions.
//
//   node demo/record.js            real model calls; the key comes from .env or the environment
//   node demo/record.js --mock     no key needed; the API is mocked (to check the pipeline)
//
// Options: --model <id> (default: the first model of the first provider with a key),
//          --out <file> (default demo/tl-dr-for-me-demo.mp4).
// Needs an ffmpeg with the drawtext and hstack filters: `ffmpeg` on PATH or $FFMPEG.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFixtures } from '../e2e/fixtures.js';
import { ROOT, stageExtension, extensionWorker, sseBody, isAnswerRequest, VALID_SUMMARY, API_URL_PATTERNS } from '../e2e/stage.js';
import { MODELS, PROVIDERS } from '../core/models.js';

// ---------- arguments and keys ----------

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const MOCK = args.includes('--mock');
const OUT = path.resolve(flag('--out') || path.join(ROOT, 'demo', 'tl-dr-for-me-demo.mp4'));

loadDotEnv(path.join(ROOT, '.env'));
const keys = {};
for (const [id, p] of Object.entries(PROVIDERS)) {
  const v = p.envVars.map((e) => process.env[e]).find(Boolean);
  if (v) keys[id] = v;
}
if (MOCK) keys.google ||= 'AIza-demo-key';
const provider = Object.keys(keys)[0];
if (!provider) {
  console.error('No API key found. Put GEMINI_API_KEY, ANTHROPIC_API_KEY or OPENAI_API_KEY in .env, or run with --mock.');
  process.exit(1);
}
const model = flag('--model') || MODELS.find((m) => m.provider === provider).id;
console.log(`provider: ${PROVIDERS[provider].name}, model: ${model}${MOCK ? ' (API mocked)' : ''}`);

// ---------- recording ----------

// Recent papers (2026): Bayesian-LoRA (ICML 2026), DAG-MoE (ICML 2026), the EB-JEPA library.
const PAGES = {
  abstract: 'https://arxiv.org/abs/2601.21003',
  pdf: 'https://arxiv.org/pdf/2606.01062',
  third: 'https://arxiv.org/abs/2602.03604',
};
// Window sizes, set through CDP once the windows exist; the recorded area is each window's
// inner size, which is measured and used for the crop. Together they fill the 1280-px frame.
const SITE = { width: 840, height: 860 }; // a normal window: tab strip and toolbar take ~140 px
const PANEL = { width: 440, height: 800 }; // a popup window: title bar takes ~80 px
const FRAME = { width: 1280, height: 720 };

// Title cards shown before and after the screen recording. Each line: [text, size, gap-after].
const INTRO_CARD = [
  ['tl;dr-for-me', 64, 18],
  ['A Chrome side panel that summarizes any page or PDF', 30, 8],
  ['for the reader you choose, with Claude, GPT or Gemini.', 30, 40],
  ['Streams as it writes  ·  JSON validated against a schema, retried once with the errors', 22, 12],
  ['PDFs  ·  Clickable sources  ·  Follow-up questions  ·  Any output language', 22, 12],
  ['Searchable history  ·  Blocked-site list  ·  Right-click menu and shortcut', 22, 12],
  ['Bring your own key. Nothing leaves the browser until you click Summarize.', 22, 0],
];
const OUTRO_CARD = [
  ['What this recording showed', 44, 28],
  ['Streaming: the summary rendered while the model was still writing', 24, 10],
  ['Schema: every reply validated; an invalid reply retried once with the errors', 24, 10],
  ['PDFs: text extracted locally with pdf.js; scanned PDFs sent as a file', 24, 10],
  ['Sources: each key point quotes the page and highlights the passage', 24, 10],
  ['Follow-ups, history, output language, blocked sites, context menu', 24, 10],
  ['Benchmark: the baseline task set on two models, with success, valid-JSON rate, latency and cost', 24, 36],
  ['github.com/swatibansal/tl-dr-for-me-chrome-extension', 24, 0],
];
const CARD_SECONDS = { intro: 9, outro: 11 };
const CARD_BG = '0x1b1a18';

const raw = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-demo-'));
const ext = stageExtension();
const { server, base } = await startFixtures();
const ctx = await chromium.launchPersistentContext(path.join(raw, 'profile'), {
  headless: false,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `--window-size=${SITE.width + 20},${SITE.height + 90}`],
  recordVideo: { dir: path.join(raw, 'video'), size: FRAME },
  viewport: null,
});
const captions = [];
let t0 = 0;
const now = () => (Date.now() - t0) / 1000;
function caption(text) {
  if (captions.length) captions.at(-1).end = now();
  captions.push({ start: now(), end: null, text });
  console.log(`${now().toFixed(1)}s  ${text}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const sw = await extensionWorker(ctx);
  const extId = new URL(sw.url()).host;

  if (MOCK) {
    for (const [id, pattern] of Object.entries(API_URL_PATTERNS)) {
      await ctx.route(pattern, (route) => {
        const body = JSON.parse(route.request().postData() || '{}');
        const reply = isAnswerRequest(id, body) ? { answer: 'Watch the lag trend over several minutes before alerting; a single spike is normal during a rebalance.' } : VALID_SUMMARY;
        return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sseBody(id, JSON.stringify(reply)) });
      });
    }
  }

  // Recording starts when a page is created. Open the two pages back to back right after t0
  // so captions and both videos share one clock; the panel's small delay is padded out later.
  const initial = ctx.pages();
  t0 = Date.now();
  const site = await ctx.newPage();
  for (const p of initial) await p.close();
  const panelPromise = ctx.waitForEvent('page');
  panelPromise.catch(() => {}); // reported through the await below, not as an unhandled rejection
  await sw.evaluate(({ url, width, height }) => chrome.windows.create({ url, type: 'popup', width, height, left: 900, top: 40 }), {
    url: `chrome-extension://${extId}/sidepanel/panel.html`,
    width: PANEL.width,
    height: PANEL.height,
  });
  const panel = await panelPromise;
  const panelDelay = now();
  await panel.waitForLoadState('load');
  const inner = (p) => p.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  // Chromium does not reliably honour --window-size or windows.create sizes; set bounds directly.
  const setBounds = async (page, bounds) => {
    const cdp = await ctx.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds });
    await cdp.detach();
  };
  await setBounds(site, { left: 20, top: 40, ...SITE });
  await setBounds(panel, { left: 20 + SITE.width + 20, top: 40, ...PANEL });
  await sleep(600);
  const boxes = { site: await inner(site), panel: await inner(panel) };
  console.log('recorded areas:', JSON.stringify(boxes));

  // The real side panel summarizes the active tab of its own window; this panel lives in a
  // separate window, so point it at the window that holds the article.
  await site.goto('about:blank');
  const siteWindowId = await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, windowType: 'normal' });
    return tab.windowId;
  });
  await panel.evaluate((windowId) => {
    const original = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = () => original({ active: true, windowId });
  }, siteWindowId);

  const status = () => panel.textContent('#status');
  const waitDone = async (ms = 150_000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const s = await status();
      if (/Done|Answered|not enough|cannot|rejected|error|too large|Could not|Stopped|usable/i.test(s)) return s;
      await sleep(150);
    }
    return status();
  };
  const summarize = async (persona) => {
    if (persona) await panel.getByRole('radio', { name: persona }).click();
    await panel.click('#go');
    const s = await waitDone();
    console.log(`   -> ${s}`);
    return s;
  };

  // 1. Key
  caption('Bring your own key: Claude, OpenAI or Gemini. The key stays in the browser.');
  await sleep(1500);
  await panel.fill(`#key-${provider}`, keys[provider]);
  await sleep(600);
  await panel.click('#keysForm button[type=submit]');
  await sleep(300);
  // The panel shows the key's last four characters as a reminder; keep them out of the video.
  await panel.evaluate(() => {
    for (const input of document.querySelectorAll('#keyFields input[type=password]')) {
      if (/^Saved/.test(input.placeholder)) input.placeholder = 'Saved';
    }
  });
  await sleep(1300);
  await panel.selectOption('#model', model);

  // 2. arXiv abstract, streaming
  await site.goto(PAGES.abstract, { waitUntil: 'domcontentloaded' });
  caption('A 2026 arXiv paper on LoRA fine-tuning, summarized for a child. The summary streams in as the model writes it.');
  await sleep(1500);
  await summarize('Child');
  await sleep(3000);

  if (await panel.isVisible('#rPoints li .source')) {
    caption('Every key point carries a quote from the page. Click "source" and the page scrolls to the passage and highlights it.');
    await sleep(1200);
    await panel.click('#rPoints li .source');
    await sleep(3500);
  }

  if (await panel.isVisible('#rQuestions .ask')) {
    caption('The suggested questions are clickable. The answer comes from the page and streams in under the summary.');
    await sleep(1200);
    await panel.click('#rQuestions .ask');
    await sleep(600);
    await panel.evaluate(() => document.getElementById('thread').scrollIntoView({ behavior: 'smooth', block: 'center' }));
    await waitDone();
    await sleep(3500);
    await panel.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  }

  // 3. arXiv PDF
  await site.goto(PAGES.pdf, { waitUntil: 'load' });
  await sleep(2500);
  caption('A Mixture-of-Experts paper as a PDF: its text is extracted locally with pdf.js, then summarized for a junior engineer.');
  await sleep(1200);
  await summarize('Junior engineer');
  await sleep(3500);

  // 4. A third paper with a custom reader
  await site.goto(PAGES.third, { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  caption('A JEPA world-model paper for a reader you describe yourself: a skeptical CFO.');
  await panel.fill('#customInput', 'a skeptical CFO');
  await sleep(600);
  await panel.click('#customForm button[type=submit]');
  await sleep(600);
  await summarize();
  await sleep(3500);

  // 5. Validation and retry, with a simulated invalid first reply
  let calls = 0;
  const retryRoute = (route) => {
    calls += 1;
    const reply = calls === 1 ? { ...VALID_SUMMARY, title: 'Reply with one key point', key_points: ['only one point'] } : VALID_SUMMARY;
    return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sseBody(provider, JSON.stringify(reply)) });
  };
  await ctx.route(API_URL_PATTERNS[provider], retryRoute);
  caption('Every reply must match a JSON schema. Here the first reply is invalid (simulated), so it is retried once with the validation errors.');
  await sleep(1500);
  await summarize('Manager');
  await sleep(4000);
  await ctx.unroute(API_URL_PATTERNS[provider], retryRoute);

  // 5b. History
  caption('Every summary is saved locally, searchable, and can be reopened. Page text is never stored.');
  await panel.click('#historyToggle');
  await sleep(1500);
  await panel.fill('#historySearch', 'Bayesian'); // reopens the real LoRA summary, not the simulated one
  await sleep(1500);
  await panel.click('#historyList li .open');
  await sleep(2500);

  // 6. Benchmark table
  await site.goto(`${base}/results`);
  caption('Benchmark: the baseline task set on two models, from npm run eval. Results are in the README.');
  await sleep(5000);
  captions.at(-1).end = now();

  const siteVideo = site.video();
  const panelVideo = panel.video();
  await panel.close();
  await site.close();
  await ctx.close();
  compose(await siteVideo.path(), await panelVideo.path(), panelDelay, boxes);
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await ctx.close().catch(() => {});
  server.close();
  fs.rmSync(ext, { recursive: true, force: true });
}

// ---------- composition ----------

/** A drawtext chain that centres `lines` vertically on the frame. Text goes through files, so no escaping. */
function cardFilters(lines, prefix, font) {
  const lineHeight = (size) => Math.round(size * 1.25);
  const total = lines.reduce((sum, [, size, gap]) => sum + lineHeight(size) + gap, 0);
  let y = Math.round((FRAME.height - total) / 2);
  return lines.map(([text, size, gap], i) => {
    const file = path.join(raw, `${prefix}-${i}.txt`);
    fs.writeFileSync(file, text);
    const filter = `drawtext=fontfile=${font}:textfile=${file}:fontsize=${size}:fontcolor=${i === 0 ? '0xffffff' : '0xd8d4cc'}:x=(w-text_w)/2:y=${y}`;
    y += lineHeight(size) + gap;
    return filter;
  });
}

function compose(sitePath, panelPath, panelDelay, boxes) {
  const ffmpeg = process.env.FFMPEG || 'ffmpeg';
  const font = ['/System/Library/Fonts/Supplemental/Arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'].find((f) => fs.existsSync(f));
  // Playwright pads each page's frames to the frame size at the top-left; crop each back to its own width.
  const even = (n) => Math.min(Math.floor(n / 2) * 2, FRAME.width);
  const h = even(Math.min(boxes.site.height, boxes.panel.height, FRAME.height));
  const siteW = even(boxes.site.width);
  const panelW = even(Math.min(boxes.panel.width, FRAME.width - siteW));
  const filters = [
    `[0:v]crop=${siteW}:${h}:0:0[a]`,
    `[1:v]crop=${panelW}:${h}:0:0,tpad=start_duration=${panelDelay.toFixed(2)}:start_mode=clone[b]`,
    `[a][b]hstack=inputs=2:shortest=1,pad=${FRAME.width}:${FRAME.height}:(ow-iw)/2:(oh-ih)/2:color=#202020[v0]`,
    // Title cards: a plain background with centred text, before and after the recording.
    `color=c=${CARD_BG}:s=${FRAME.width}x${FRAME.height}:d=${CARD_SECONDS.intro}:r=25,${cardFilters(INTRO_CARD, 'intro', font).join(',')}[intro]`,
    `color=c=${CARD_BG}:s=${FRAME.width}x${FRAME.height}:d=${CARD_SECONDS.outro}:r=25,${cardFilters(OUTRO_CARD, 'outro', font).join(',')}[outro]`,
  ];
  let last = 'v0';
  captions.forEach((c, i) => {
    const file = path.join(raw, `caption-${i}.txt`);
    fs.writeFileSync(file, c.text);
    const next = `v${i + 1}`;
    filters.push(
      `[${last}]drawtext=fontfile=${font}:textfile=${file}:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=12:x=(w-text_w)/2:y=h-th-36:enable='between(t,${c.start.toFixed(2)},${(c.end ?? c.start + 5).toFixed(2)})'[${next}]`,
    );
    last = next;
  });
  filters.push(`[${last}]fps=25,format=yuv420p[main]`, '[intro][main][outro]concat=n=3:v=1:a=0[out]');
  last = 'out';
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  execFileSync(
    ffmpeg,
    ['-y', '-i', sitePath, '-i', panelPath, '-filter_complex', filters.join(';'), '-map', `[${last}]`, '-r', '25', '-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  const mb = (fs.statSync(OUT).size / 1048576).toFixed(1);
  console.log(`\nwrote ${OUT} (${mb} MB, ${now().toFixed(0)} s)`);
}

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (!(m[1] in process.env)) process.env[m[1]] = value;
  }
}
