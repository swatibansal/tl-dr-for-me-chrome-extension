// Records the demo video: the extension running in Chromium against real arXiv and Wikipedia
// pages, with the side panel shown in a window beside the page (automation cannot open
// Chrome's real side panel). Two page recordings are composed side by side with captions.
//
//   node demo/record.js            real model calls; the key comes from .env or the environment
//   node demo/record.js --mock     no key needed; the API is mocked (to check the pipeline)
//
// Options: --model <id> (default: the first model of the first provider with a key),
//          --out <file> (default demo/tl-dr-for-me-demo.mp4),
//          --recompose <dir> rebuild the video from a saved recording (slides and captions only).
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
const captions = []; // [{ start, end, text }] in seconds from the start of the recording
let raw; // working directory for this run's recordings and text files
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const MOCK = args.includes('--mock');
const OUT = path.resolve(flag('--out') || path.join(ROOT, 'demo', 'tl-dr-for-me-demo.mp4'));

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

// Slides composed around the screen recording: an intro, four feature slides and a call to
// action. Copy is for viewers deciding whether to install: features and benefits, not test criteria.
const REPO = 'github.com/swatibansal/tl-dr-for-me-chrome-extension';
const THEME = { bg: '0x1b1a18', accent: '0x7f8cf0', text: '0xeeeae2', muted: '0x9c978e', white: '0xffffff' };
const SLIDES = {
  before: [
    {
      type: 'intro',
      seconds: 7,
      title: 'tl;dr-for-me',
      tagline: 'Free, open-source AI summarizer for Chrome',
      sub: 'Summarize any web page or PDF for the reader you choose, with Claude, GPT or Gemini.',
      pills: 'Bring your own key   ·   No account   ·   Nothing is sent until you click Summarize',
    },
  ],
  after: [
    {
      type: 'feature',
      seconds: 7,
      kicker: 'FOR THE READER YOU CHOOSE',
      title: 'Written for your reader',
      bullets: [
        'Six built-in readers: child, college student, professional, junior engineer, manager, skeptic',
        'Or describe anyone in your own words: "a skeptical CFO", "my grandmother", "a new hire"',
        'Short, medium or detailed',
        'In the page\'s own language, or in Hindi, Spanish or French',
      ],
    },
    {
      type: 'feature',
      seconds: 7,
      kicker: 'GROUNDED IN THE PAGE',
      title: 'Trust what you read',
      bullets: [
        'Every key point quotes the page; click "source" and the page scrolls to the passage',
        'Ask follow-up questions; answers come from the page, not from the open internet',
        'The same structure every time: title, TL;DR, key points, glossary, questions',
        'Replies are checked against a strict schema before you see them',
      ],
    },
    {
      type: 'feature',
      seconds: 7,
      kicker: 'WHERE YOU READ',
      title: 'Works wherever you read',
      bullets: [
        'A Chrome side panel that stays open while you read; the summary streams in live',
        'PDFs too: papers, reports and scans, with text extracted locally',
        'Right-click "Summarize for…" on any page or selection, or press Alt+Shift+S',
        'Searchable history, and export as rich text, Markdown, email or PDF',
      ],
    },
    {
      type: 'feature',
      seconds: 7,
      kicker: 'YOUR DATA STAYS YOURS',
      title: 'Private by design',
      bullets: [
        'Your API key stays in the browser and goes only to its own provider',
        'A blocked-site list: webmail, banking, payments and password managers are never read',
        'No account, no tracking, no middleman server',
        'Page text is never stored; history keeps only the summary',
      ],
    },
    {
      type: 'cta',
      seconds: 9,
      title: 'Try it on your next paper',
      steps: [
        'Clone the repository and open chrome://extensions',
        'Turn on Developer mode and choose "Load unpacked"',
        'Paste a Claude, OpenAI or Gemini key, then click Summarize',
      ],
      url: REPO,
      line: 'Star the repo, open an issue, or add a reader of your own.',
    },
  ],
};

// ---------- slides ----------

const FONT_REGULAR = ['/System/Library/Fonts/Supplemental/Arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'].find((f) => fs.existsSync(f));
const FONT_BOLD = ['/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'].find((f) => fs.existsSync(f)) || FONT_REGULAR;
const LEFT = 150;
let textFiles = 0;

/** One drawtext filter. Text goes through a file so nothing needs escaping. */
function text(str, { size, color, x = LEFT, y, bold = false }) {
  const file = path.join(raw, `text-${textFiles++}.txt`);
  fs.writeFileSync(file, str);
  return `drawtext=fontfile='${bold ? FONT_BOLD : FONT_REGULAR}':textfile='${file}':fontsize=${size}:fontcolor=${color}:x=${x}:y=${y}`;
}
const box = (x, y, w, h, color) => `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=${color}:t=fill`;
const footer = () => [
  text(REPO, { size: 18, color: THEME.muted, y: FRAME.height - 64 }),
  text('tl;dr-for-me', { size: 18, color: THEME.muted, x: `w-text_w-${LEFT}`, y: FRAME.height - 64, bold: true }),
];

function slideFilters(slide) {
  const centered = '(w-text_w)/2';
  if (slide.type === 'intro') {
    return [
      text(slide.title, { size: 96, color: THEME.white, x: centered, y: 212, bold: true }),
      box(`(${FRAME.width}-120)/2`, 338, 120, 5, THEME.accent),
      text(slide.tagline, { size: 34, color: THEME.text, x: centered, y: 378 }),
      text(slide.sub, { size: 24, color: THEME.muted, x: centered, y: 436 }),
      text(slide.pills, { size: 20, color: THEME.muted, x: centered, y: 512 }),
      ...footer(),
    ];
  }
  if (slide.type === 'cta') {
    const filters = [text(slide.title, { size: 52, color: THEME.white, y: 128, bold: true }), box(LEFT, 204, 72, 5, THEME.accent)];
    slide.steps.forEach((step, i) => {
      const y = 250 + i * 60;
      filters.push(text(`${i + 1}`, { size: 30, color: THEME.accent, y, bold: true }), text(step, { size: 28, color: THEME.text, x: LEFT + 48, y }));
    });
    filters.push(text(slide.url, { size: 36, color: THEME.white, y: 458, bold: true }), text(slide.line, { size: 22, color: THEME.muted, y: 522 }));
    filters.push(text('tl;dr-for-me', { size: 18, color: THEME.muted, x: `w-text_w-${LEFT}`, y: FRAME.height - 64, bold: true }));
    return filters;
  }
  // feature slide
  const filters = [
    box(LEFT, 118, 56, 4, THEME.accent),
    text(slide.kicker, { size: 18, color: THEME.accent, y: 138, bold: true }),
    text(slide.title, { size: 50, color: THEME.white, y: 170, bold: true }),
  ];
  slide.bullets.forEach((line, i) => {
    const y = 268 + i * 56;
    filters.push(box(LEFT, y + 10, 10, 10, THEME.accent), text(line, { size: 26, color: THEME.text, x: LEFT + 32, y }));
  });
  filters.push(...footer());
  return filters;
}

// ---------- entry ----------

const RECOMPOSE = flag('--recompose');
if (RECOMPOSE) {
  // Rebuild the video from a saved recording; slides and captions come from this file.
  const job = JSON.parse(fs.readFileSync(path.join(RECOMPOSE, 'compose.json'), 'utf8'));
  captions.push(...job.captions);
  raw = RECOMPOSE;
  compose(job);
  process.exit(0);
}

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

raw = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-demo-'));
const ext = stageExtension();
const { server, base } = await startFixtures();
const ctx = await chromium.launchPersistentContext(path.join(raw, 'profile'), {
  headless: false,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `--window-size=${SITE.width + 20},${SITE.height + 90}`],
  recordVideo: { dir: path.join(raw, 'video'), size: FRAME },
  viewport: null,
});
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
    let s = await waitDone();
    if (/error|Could not|rejected|usable/i.test(s)) {
      // a provider hiccup; one more try keeps the take usable
      await sleep(4000);
      await panel.click('#go');
      s = await waitDone();
    }
    console.log(`   -> ${s}`);
    return s;
  };

  // 1. Key
  caption('Add your own Claude, OpenAI or Gemini key once. It stays in your browser.');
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
  caption('Open any article and pick a reader. Here, a 2026 LoRA paper explained to a child. It streams in as it is written.');
  await sleep(1500);
  await summarize('Child');
  await sleep(3000);

  if (await panel.isVisible('#rPoints li .source')) {
    caption('Every key point quotes the page. Click "source" and the page scrolls to the passage and highlights it.');
    await sleep(1200);
    await panel.click('#rPoints li .source');
    await sleep(3500);
  }

  if (await panel.isVisible('#rQuestions .ask')) {
    caption('Curious? Click a suggested question. The answer comes from the page itself.');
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
  caption('PDFs work too. This Mixture-of-Experts paper is read locally and summarized for a junior engineer.');
  await sleep(1200);
  await summarize('Junior engineer');
  await sleep(3500);

  // 4. A third paper with a custom reader
  await site.goto(PAGES.third, { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  caption('Describe any reader and pick a language. A JEPA world-model paper for a skeptical CFO, in Hindi.');
  await panel.fill('#customInput', 'a skeptical CFO');
  await sleep(600);
  await panel.click('#customForm button[type=submit]');
  await sleep(600);
  await panel.selectOption('#language', 'hi');
  await sleep(600);
  await summarize();
  await sleep(4500);
  await panel.selectOption('#language', 'auto');

  // 5. History
  caption('Every summary is saved on your computer. Search it, reopen it, export it.');
  await panel.click('#historyToggle');
  await sleep(1500);
  await panel.fill('#historySearch', 'Bayesian'); // reopens the real LoRA summary, not the simulated one
  await sleep(1500);
  if (!(await panel.isVisible('#historyList li .open'))) {
    await panel.fill('#historySearch', ''); // mock replies never mention it; open the newest entry instead
    await sleep(800);
  }
  await panel.click('#historyList li .open');
  await sleep(2500);

  await sleep(1500);
  captions.at(-1).end = now();

  const siteVideo = site.video();
  const panelVideo = panel.video();
  await panel.close();
  await site.close();
  await ctx.close();
  const job = { sitePath: await siteVideo.path(), panelPath: await panelVideo.path(), panelDelay, boxes, captions };
  fs.writeFileSync(path.join(raw, 'compose.json'), JSON.stringify(job, null, 2));
  console.log(`recording saved in ${raw} (re-run with --recompose ${raw} to change slides or captions without new API calls)`);
  compose(job);
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await ctx.close().catch(() => {});
  server.close();
  fs.rmSync(ext, { recursive: true, force: true });
}

// ---------- composition ----------

function compose({ sitePath, panelPath, panelDelay, boxes }) {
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
  ];
  // Slides: a plain background with text, before and after the recording.
  const slide = (label, sl) => `color=c=${THEME.bg}:s=${FRAME.width}x${FRAME.height}:d=${sl.seconds}:r=25,${slideFilters(sl).join(',')}[${label}]`;
  const before = SLIDES.before.map((sl, i) => slide(`before${i}`, sl));
  const after = SLIDES.after.map((sl, i) => slide(`after${i}`, sl));
  filters.push(...before, ...after);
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
  const order = [...SLIDES.before.map((_, i) => `[before${i}]`), '[main]', ...SLIDES.after.map((_, i) => `[after${i}]`)];
  filters.push(`[${last}]fps=25,format=yuv420p[main]`, `${order.join('')}concat=n=${order.length}:v=1:a=0[out]`);
  last = 'out';
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  execFileSync(
    ffmpeg,
    ['-y', '-i', sitePath, '-i', panelPath, '-filter_complex', filters.join(';'), '-map', `[${last}]`, '-r', '25', '-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  const mb = (fs.statSync(OUT).size / 1048576).toFixed(1);
  const recorded = captions.length ? captions.at(-1).end ?? captions.at(-1).start : 0;
  console.log(`\nwrote ${OUT} (${mb} MB; recording ${recorded.toFixed(0)} s plus slides)`);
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
