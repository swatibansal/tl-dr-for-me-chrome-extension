// Records the demo video: the extension running in Chromium against real arXiv pages, with the
// side panel shown in a window beside the page (automation cannot open Chrome's real side
// panel). The two recordings are composed side by side with chapter labels and captions, and
// title slides are added before and after. A narrator reads each caption and slide: Gemini's
// speech model when a Gemini key is present, otherwise macOS `say`.
//
//   node demo/record.js            real model calls; the key comes from .env or the environment
//   node demo/record.js --mock     no key needed; the API is mocked (to check the pipeline)
//
// Options: --model <id> (default: the first model of the first provider with a key),
//          --out <file> (default demo/tl-dr-for-me-demo-v2.mp4),
//          --recompose <dir> rebuild the video from a saved recording (slides and captions only).
//          --silent  no narration.
// Needs an ffmpeg with the drawtext and hstack filters: `ffmpeg` on PATH or $FFMPEG.
//
// Two things in the recording are drawn into the page rather than captured, because a screen
// recording of Chromium shows page content only: the right-click menu (its items are the
// extension's real menu items) and the keyboard-shortcut hint.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFixtures } from '../e2e/fixtures.js';
import { ROOT, stageExtension, extensionWorker, sseBody, isAnswerRequest, VALID_SUMMARY, API_URL_PATTERNS } from '../e2e/stage.js';
import { MODELS, PROVIDERS } from '../core/models.js';
import { BUILT_IN_PERSONAS } from '../core/personas.js';

// ---------- arguments ----------

const args = process.argv.slice(2);
const captions = []; // [{ start, end, text, chapter }] in seconds from the start of the recording
let raw; // working directory for this run's recordings and text files
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const MOCK = args.includes('--mock');
const SILENT = args.includes('--silent');
const OUT = path.resolve(flag('--out') || path.join(ROOT, 'demo', 'tl-dr-for-me-demo-v2.mp4'));

// ---------- recording ----------

// Recent papers (2026): Bayesian-LoRA (ICML 2026), DAG-MoE (ICML 2026), the EB-JEPA library.
const PAGES = {
  abstract: 'https://arxiv.org/abs/2601.21003',
  pdf: 'https://arxiv.org/pdf/2606.01062',
  third: 'https://arxiv.org/abs/2602.03604',
  blocked: 'https://www.chase.com/',
};
// Window sizes, set through CDP once the windows exist; the recorded area is each window's
// inner size, which is measured and used for the crop. Together they fill the 1280-px frame.
const SITE = { width: 760, height: 860 }; // a normal window: tab strip and toolbar take ~140 px
const PANEL = { width: 520, height: 800 }; // a popup window: title bar takes ~80 px
const PANEL_ZOOM = '1.1'; // the panel is the subject; make its text readable at 720p
const FRAME = { width: 1280, height: 720 };

// Slides composed around the screen recording: an intro, four feature slides and a call to
// action. Copy is for viewers deciding whether to install: features and benefits, not test criteria.
const REPO = 'github.com/swatibansal/tl-dr-for-me-chrome-extension';
const THEME = { bg: '0x1b1a18', accent: '0x7f8cf0', text: '0xeeeae2', muted: '0x9c978e', white: '0xffffff' };
const SLIDES = {
  before: [
    {
      type: 'intro',
      seconds: 6,
      say: 'T-L-D-R for me is a free, open-source Chrome extension that summarizes any web page or PDF for the reader you choose, using Claude, GPT or Gemini with your own key.',
      title: 'tl;dr-for-me',
      tagline: 'Free, open-source AI summarizer for Chrome',
      sub: 'Any web page or PDF, summarized for the reader you choose, with Claude, GPT or Gemini.',
      pills: 'Bring your own key   ·   No account   ·   Nothing is sent until you click Summarize',
    },
  ],
  after: [
    {
      type: 'feature',
      seconds: 7,
      say: 'Choose from six built-in readers or describe your own, pick a length, and read the summary in the page\'s language or in Hindi, Spanish or French.',
      kicker: 'FOR THE READER YOU CHOOSE',
      title: 'Written for your reader',
      bullets: [
        'Six readers built in: child, student, professional, engineer, manager, skeptic',
        'Or describe anyone: "a skeptical CFO", "my grandmother", "a new hire"',
        'Short, medium or detailed; the whole page or just the text you select',
        'In the page\'s own language, or in Hindi, Spanish or French',
      ],
    },
    {
      type: 'feature',
      seconds: 7,
      say: 'Every key point quotes the page, follow-up answers come from the page itself, and each reply is checked against a strict schema before you see it.',
      kicker: 'GROUNDED IN THE PAGE',
      title: 'Trust what you read',
      bullets: [
        'Every key point quotes the page; click "source" to jump to the passage',
        'Ask follow-up questions; answers come from the page, not the internet',
        'The same shape every time: title, TL;DR, key points, glossary, questions',
        'Replies are checked against a strict schema before you see them',
      ],
    },
    {
      type: 'feature',
      seconds: 7,
      say: 'It lives in Chrome\'s side panel, handles PDFs, opens from the right-click menu or a keyboard shortcut, keeps a searchable history, and exports wherever you need it.',
      kicker: 'WHERE AND HOW YOU READ',
      title: 'Fits into your reading',
      bullets: [
        'A Chrome side panel that stays open while you read; summaries stream in',
        'PDFs too: papers, reports and scans, with text extracted on your computer',
        'Right-click "Summarize for…" on a page or selection, or press Alt+Shift+S',
        'Searchable history; export as rich text, Markdown, email, PDF or a file',
      ],
    },
    {
      type: 'feature',
      seconds: 7,
      say: 'Your key stays in the browser, sensitive sites are never read, and there is no account, no tracking, and no server in between.',
      kicker: 'YOUR DATA STAYS YOURS',
      title: 'Private by design',
      bullets: [
        'Your API key stays in the browser and goes only to its own provider',
        'Webmail, banking, payments and password managers are never read',
        'No account, no tracking, no middleman server',
        'Page text is never stored; history keeps only the summary',
      ],
    },
    {
      type: 'cta',
      seconds: 9,
      say: 'To try it, clone the repository, load it unpacked in Chrome, paste a key, and click Summarize. Star the repo, open an issue, or add a reader of your own.',
      title: 'Try it on your next paper',
      steps: ['Clone the repository and open chrome://extensions', 'Turn on Developer mode and choose "Load unpacked"', 'Paste a Claude, OpenAI or Gemini key, then click Summarize'],
      url: REPO,
      line: 'Star the repo, open an issue, or add a reader of your own.',
    },
  ],
};

// What is shown and said at each step, in order. `text` is the caption; `say` is the narration.
const SCRIPT = {
  open: {
    chapter: 'Open it anywhere',
    text: 'Open the panel from the toolbar icon, with Alt+Shift+S, or from the right-click menu.',
    say: 'Open the panel from the toolbar icon, with Alt, Shift, S, or from the right-click menu.',
  },
  key: {
    chapter: 'Set up once',
    text: 'Paste your own Claude, OpenAI or Gemini key once. It stays in your browser and goes only to its provider.',
    say: 'Paste your own Claude, OpenAI or Gemini key once. It stays in your browser and is sent only to its own provider.',
  },
  model: {
    chapter: 'Set up once',
    text: 'Pick a model. Three providers, three models each; only the providers you gave a key for are listed.',
    say: 'Then pick a model. Three providers, three models each; only the providers you have a key for are listed.',
  },
  rightClick: {
    chapter: 'Right-click to summarize',
    text: 'Right-click any page or selection: Summarize for → Child. A 2026 LoRA paper, explained to an eight-year-old.',
    say: 'Right-click any page or selection, choose Summarize for, and pick a reader. Here, a 2026 LoRA paper, explained to an eight-year-old.',
  },
  streams: {
    chapter: 'Right-click to summarize',
    text: 'The summary streams in as it is written: a TL;DR, key points, a glossary and questions, always in that shape.',
    say: 'The summary streams in as it is written: a T-L-D-R, key points, a glossary and questions, always in the same shape.',
  },
  sources: {
    chapter: 'Sources you can check',
    text: 'Every key point quotes the page. Click "source" and the page scrolls to the passage and highlights it.',
    say: 'Every key point quotes the page. Click source, and the page scrolls to the passage and highlights it.',
  },
  ask: {
    chapter: 'Ask follow-ups',
    text: 'Curious? Click a suggested question or type your own. Answers come from the page, not from the open internet.',
    say: 'Curious? Click a suggested question or type your own. Answers come from the page, not from the open internet.',
  },
  exports: {
    chapter: 'Take it with you',
    text: 'Copy it as rich text or Markdown, email it, download it, or save it as a PDF.',
    say: 'Take it with you: copy it as rich text or Markdown, email it, download it, or save it as a PDF.',
  },
  pdf: {
    chapter: 'PDFs too',
    text: 'PDFs work too. The text is extracted on your computer; a scan is read by the model instead. Here, a Mixture-of-Experts paper in detail for a junior engineer.',
    say: 'PDFs work too. The text is extracted on your computer; a scanned PDF is read by the model instead. Here, a Mixture-of-Experts paper, in detail, for a junior engineer.',
  },
  custom: {
    chapter: 'Any reader, any language',
    text: 'Describe any reader and pick a language. A JEPA world-model paper for a skeptical CFO, in Hindi.',
    say: 'Describe any reader and pick a language. A JEPA world-model paper for a skeptical C F O, in Hindi.',
  },
  blocked: {
    chapter: 'Private by design',
    text: 'Webmail, banks, payments and password managers are never read, even if you ask. Edit the list in Settings.',
    say: 'Webmail, banks, payment sites and password managers are never read, even if you ask. You can edit the list in Settings.',
  },
  history: {
    chapter: 'Searchable history',
    text: 'Every summary is saved on your computer, never the page text. Search it, reopen it, export it.',
    say: 'Every summary is saved on your computer, never the page text. Search it, reopen it, export it.',
  },
};

// ---------- narration ----------

// Same voice on each; the next model is used when one runs out of daily free-tier quota.
const TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview'];
let ttsModel = 0;
const TTS_VOICE = 'Kore';
const FFMPEG = process.env.FFMPEG || 'ffmpeg';

/** Seconds of audio in a file, read from ffmpeg's banner. */
function audioSeconds(file) {
  let banner = '';
  try {
    execFileSync(FFMPEG, ['-i', file], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (e) {
    banner = String(e.stderr || '');
  }
  const m = banner.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

/** Speak `text` into a wav file: Gemini's speech model with a key, else macOS `say`. */
async function speech(text, googleKey) {
  // Clips are cached by their text across runs, so a retry after a busy model reuses them.
  const cacheDir = path.join(os.tmpdir(), 'tldr-for-me-narration', googleKey ? TTS_VOICE : 'say');
  fs.mkdirSync(cacheDir, { recursive: true });
  const file = path.join(cacheDir, `${createHash('sha1').update(text).digest('hex').slice(0, 16)}.wav`);
  if (fs.existsSync(file)) return { file, seconds: audioSeconds(file) };
  if (googleKey) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const model = TTS_MODELS[ttsModel];
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': googleKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: TTS_VOICE } } } },
        }),
      });
      if (res.status === 429 || res.status === 503) {
        const body = await res.text();
        if (/PerDay/.test(body) && ttsModel < TTS_MODELS.length - 1) {
          console.log(`\nspeech: ${model} is out of daily quota, switching to ${TTS_MODELS[++ttsModel]}`);
          continue;
        }
        const wait = 15 * (attempt + 1);
        console.log(`\nspeech: HTTP ${res.status}, waiting ${wait} s`);
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      if (!res.ok) throw new Error(`speech: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      const part = (await res.json()).candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
      if (!part) throw new Error('speech: no audio in the reply');
      const bytes = Buffer.from(part.inlineData.data, 'base64');
      if (/audio\/wav/.test(part.inlineData.mimeType)) fs.writeFileSync(file, bytes);
      else {
        const rate = (part.inlineData.mimeType.match(/rate=(\d+)/) || [])[1] || '24000';
        const pcm = file.replace(/\.wav$/, '.pcm');
        fs.writeFileSync(pcm, bytes);
        execFileSync(FFMPEG, ['-y', '-v', 'error', '-f', 's16le', '-ar', rate, '-ac', '1', '-i', pcm, file]);
      }
      return { file, seconds: audioSeconds(file) };
    }
    throw new Error('speech: the model stayed busy');
  }
  const aiff = file.replace(/\.wav$/, '.aiff');
  execFileSync('say', ['-v', 'Samantha', '-r', '175', '-o', aiff, text]);
  execFileSync(FFMPEG, ['-y', '-v', 'error', '-i', aiff, file]);
  return { file, seconds: audioSeconds(file) };
}

/** Synthesize every line up front, so the recording can hold each step until its line ends. */
async function prepareNarration(googleKey) {
  const lines = [...Object.values(SCRIPT), ...SLIDES.before, ...SLIDES.after];
  console.log(`narration: ${lines.length} lines, ${googleKey ? `${TTS_MODELS[0]} (${TTS_VOICE})` : 'macOS say'}`);
  for (const line of lines) {
    line.audio = await speech(line.say, googleKey);
    process.stdout.write('.');
    if (googleKey) await new Promise((r) => setTimeout(r, 2500)); // stay under the free tier's rate
  }
  console.log();
  for (const sl of [...SLIDES.before, ...SLIDES.after]) sl.seconds = Math.max(sl.seconds, Math.ceil(sl.audio.seconds + 1.2));
}

// ---------- slides ----------

const FONT_REGULAR = ['/System/Library/Fonts/Supplemental/Arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'].find((f) => fs.existsSync(f));
const FONT_BOLD = ['/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'].find((f) => fs.existsSync(f)) || FONT_REGULAR;
const LEFT = 120;
let textFiles = 0;

/** One drawtext filter. Text goes through a file so nothing needs escaping. */
function text(str, { size, color, x = LEFT, y, bold = false, extra = '' }) {
  const file = path.join(raw, `text-${textFiles++}.txt`);
  fs.writeFileSync(file, str);
  return `drawtext=fontfile='${bold ? FONT_BOLD : FONT_REGULAR}':textfile='${file}':fontsize=${size}:fontcolor=${color}:x=${x}:y=${y}${extra}`;
}
const box = (x, y, w, h, color) => `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=${color}:t=fill`;
const footer = () => [
  text(REPO, { size: 20, color: THEME.muted, y: FRAME.height - 60 }),
  text('tl;dr-for-me', { size: 20, color: THEME.muted, x: `w-text_w-${LEFT}`, y: FRAME.height - 60, bold: true }),
];

function slideFilters(slide) {
  const centered = '(w-text_w)/2';
  if (slide.type === 'intro') {
    return [
      text(slide.title, { size: 104, color: THEME.white, x: centered, y: 196, bold: true }),
      box(`(${FRAME.width}-120)/2`, 330, 120, 5, THEME.accent),
      text(slide.tagline, { size: 38, color: THEME.text, x: centered, y: 372 }),
      text(slide.sub, { size: 26, color: THEME.muted, x: centered, y: 436 }),
      text(slide.pills, { size: 22, color: THEME.muted, x: centered, y: 520 }),
      ...footer(),
    ];
  }
  if (slide.type === 'cta') {
    const filters = [text(slide.title, { size: 58, color: THEME.white, y: 110, bold: true }), box(LEFT, 192, 72, 5, THEME.accent)];
    slide.steps.forEach((step, i) => {
      const y = 240 + i * 64;
      filters.push(text(`${i + 1}`, { size: 32, color: THEME.accent, y, bold: true }), text(step, { size: 30, color: THEME.text, x: LEFT + 52, y }));
    });
    filters.push(text(slide.url, { size: 40, color: THEME.white, y: 466, bold: true }), text(slide.line, { size: 24, color: THEME.muted, y: 536 }));
    filters.push(text('tl;dr-for-me', { size: 20, color: THEME.muted, x: `w-text_w-${LEFT}`, y: FRAME.height - 60, bold: true }));
    return filters;
  }
  // feature slide
  const filters = [box(LEFT, 104, 56, 4, THEME.accent), text(slide.kicker, { size: 20, color: THEME.accent, y: 126, bold: true }), text(slide.title, { size: 58, color: THEME.white, y: 158, bold: true })];
  slide.bullets.forEach((line, i) => {
    const y = 268 + i * 72;
    filters.push(box(LEFT, y + 12, 12, 12, THEME.accent), text(line, { size: 30, color: THEME.text, x: LEFT + 36, y }));
  });
  filters.push(...footer());
  return filters;
}

/** Break a caption into lines that fit the frame. */
function wrap(str, max = 66) {
  const lines = [];
  let line = '';
  for (const word of str.split(' ')) {
    if (line && (line + ' ' + word).length > max) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.join('\n');
}

// ---------- entry ----------

const RECOMPOSE = flag('--recompose');
if (RECOMPOSE) {
  // Rebuild the video from a saved recording; slides and captions come from this file.
  const job = JSON.parse(fs.readFileSync(path.join(RECOMPOSE, 'compose.json'), 'utf8'));
  captions.push(...job.captions);
  raw = RECOMPOSE;
  [...SLIDES.before, ...SLIDES.after].forEach((sl, i) => Object.assign(sl, job.slides?.[i] || {}));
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
if (!SILENT) await prepareNarration(MOCK ? null : keys.google);
const ext = stageExtension();
const { server } = await startFixtures();
const ctx = await chromium.launchPersistentContext(path.join(raw, 'profile'), {
  headless: false,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `--window-size=${SITE.width + 20},${SITE.height + 90}`],
  recordVideo: { dir: path.join(raw, 'video'), size: FRAME },
  viewport: null,
});
let t0 = 0;
const now = () => (Date.now() - t0) / 1000;
async function caption(id) {
  const prev = captions.at(-1);
  if (prev?.audio) {
    const left = prev.start + prev.audio.seconds + 0.5 - now();
    if (left > 0) await sleep(left * 1000); // never cut the narrator off
  }
  if (prev) prev.end = now();
  const { chapter, text, audio } = SCRIPT[id];
  captions.push({ start: now(), end: null, text, chapter, audio });
  console.log(`${now().toFixed(1)}s  [${chapter}] ${text}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // The PDF export opens Chrome's print dialog, which a recording cannot show; keep the view.
  await ctx.addInitScript(() => {
    window.print = () => {};
  });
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
  await panel.evaluate((zoom) => (document.body.style.zoom = zoom), PANEL_ZOOM);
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
  // separate window, so point it at the window that holds the article, and open the tabs it
  // creates (the PDF export view) there as well.
  await site.goto('about:blank');
  const siteTab = await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, windowType: 'normal' });
    return { id: tab.id, windowId: tab.windowId };
  });
  await panel.evaluate(({ id, windowId }) => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = () => query({ active: true, windowId });
    // A new tab would leave the recorded page in the background with no frames; navigate it.
    chrome.tabs.create = (props) => chrome.tabs.update(id, { url: props.url });
  }, siteTab);

  const status = () => panel.textContent('#status');
  const waitDone = async (ms = 150_000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const s = await status();
      if (/Done|Answered|not enough|cannot|rejected|error|too large|Could not|Stopped|usable|blocked/i.test(s)) return s;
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
  const scrollPanelTo = (selector) => panel.evaluate((sel) => document.querySelector(sel)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), selector);

  // 1. Open it: the panel area stays dark until the shortcut hint, then the panel appears.
  await site.goto(PAGES.abstract, { waitUntil: 'domcontentloaded' });
  await caption('open');
  await sleep(1200);
  await site.evaluate(showShortcutHint);
  await sleep(700);
  const panelShownAt = now();
  await sleep(2300);
  await site.evaluate(() => document.getElementById('tldr-demo-hint')?.remove());

  // 2. Key and model
  await caption('key');
  await sleep(1200);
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
  await sleep(1200);
  await caption('model');
  await sleep(800);
  await panel.selectOption('#model', model);
  await sleep(1500);

  // 3. Right-click menu, then the first summary streams in
  await caption('rightClick');
  await sleep(800);
  await site.evaluate(showContextMenu, { readers: BUILT_IN_PERSONAS.map((p) => p.name), step: 1 });
  await sleep(1100);
  await site.evaluate(showContextMenu, { readers: BUILT_IN_PERSONAS.map((p) => p.name), step: 2 });
  await sleep(1300);
  await site.evaluate(() => document.getElementById('tldr-demo-menu')?.remove());
  // What the menu item does: the service worker records the request and the panel picks it up.
  await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, windowType: 'normal' });
    await chrome.storage.session.set({ pendingRun: { tabId: tab.id, personaId: 'child', at: Date.now() } });
  });
  await sleep(1500);
  await caption('streams');
  let s = await waitDone();
  if (/error|Could not|rejected|usable/i.test(s)) {
    await sleep(4000);
    s = await summarize('Child');
  }
  console.log(`   -> ${s}`);
  await sleep(3000);

  if (await panel.isVisible('#rPoints li .source')) {
    await caption('sources');
    await sleep(1200);
    await panel.click('#rPoints li .source');
    await sleep(3500);
  }

  if (await panel.isVisible('#rQuestions .ask')) {
    await caption('ask');
    await sleep(1200);
    await panel.click('#rQuestions .ask');
    await sleep(600);
    await scrollPanelTo('#thread');
    await waitDone();
    await sleep(3500);
  }

  // 4. Exports
  await caption('exports');
  await scrollPanelTo('#exports');
  await sleep(1200);
  await panel.click('#copyMd');
  await sleep(1600);
  await panel.click('#pdf');
  await site.waitForURL(/export\/print\.html/);
  await site.waitForLoadState('load');
  await sleep(3600);
  await panel.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));

  // 5. arXiv PDF, detailed
  await site.goto(PAGES.pdf, { waitUntil: 'load' });
  await sleep(2000);
  await caption('pdf');
  await panel.selectOption('#length', 'detailed');
  await sleep(1000);
  await summarize('Junior engineer');
  await sleep(3500);
  await panel.selectOption('#length', 'medium');

  // 6. A third paper with a custom reader and another language
  await site.goto(PAGES.third, { waitUntil: 'domcontentloaded' });
  await sleep(1000);
  await caption('custom');
  await panel.fill('#customInput', 'a skeptical CFO');
  await sleep(600);
  await panel.click('#customForm button[type=submit]');
  await sleep(600);
  await panel.selectOption('#language', 'hi');
  await sleep(600);
  await summarize();
  await sleep(4000);
  await panel.selectOption('#language', 'auto');

  // 7. Blocked sites
  await site.goto(PAGES.blocked, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => {});
  await sleep(1000);
  await caption('blocked');
  await sleep(1000);
  await panel.click('#go');
  await waitDone();
  await sleep(3000);

  // 8. History, back on the first paper
  await site.goto(PAGES.abstract, { waitUntil: 'domcontentloaded' });
  await sleep(800);
  await caption('history');
  await panel.click('#historyToggle');
  await sleep(1500);
  await panel.fill('#historySearch', 'Bayesian'); // reopens the real LoRA summary, not the simulated one
  await sleep(1500);
  if (!(await panel.isVisible('#historyList li .open'))) {
    await panel.fill('#historySearch', ''); // mock replies never mention it; open the newest entry instead
    await sleep(800);
  }
  await panel.click('#historyList li .open');
  await sleep(3000);

  await sleep(1000);
  const lastLine = captions.at(-1);
  if (lastLine.audio) {
    const left = lastLine.start + lastLine.audio.seconds + 0.8 - now();
    if (left > 0) await sleep(left * 1000);
  }
  lastLine.end = now();

  const siteVideo = site.video();
  const panelVideo = panel.video();
  await panel.close();
  await site.close();
  await ctx.close();
  const slides = [...SLIDES.before, ...SLIDES.after].map(({ seconds, audio }) => ({ seconds, audio }));
  const job = { sitePath: await siteVideo.path(), panelPath: await panelVideo.path(), panelDelay, panelShownAt, boxes, captions, slides };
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

// ---------- drawn into the page (these run inside the page) ----------

/** A keycap hint in the middle of the page. */
function showShortcutHint() {
  document.getElementById('tldr-demo-hint')?.remove();
  const hint = document.createElement('div');
  hint.id = 'tldr-demo-hint';
  hint.style.cssText =
    'position:fixed;left:50%;top:44%;transform:translate(-50%,-50%);z-index:2147483647;background:rgba(27,26,24,.94);color:#eeeae2;' +
    'padding:26px 34px;border-radius:16px;font:500 20px/1.3 -apple-system,"Segoe UI",Arial,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.35);text-align:center';
  const keys = document.createElement('div');
  keys.style.cssText = 'display:flex;gap:10px;align-items:center;justify-content:center;margin-bottom:14px';
  ['Alt', '+', 'Shift', '+', 'S'].forEach((k) => {
    const el = document.createElement('span');
    el.textContent = k;
    el.style.cssText =
      k === '+'
        ? 'color:#9c978e;font-size:22px'
        : 'display:inline-block;min-width:34px;padding:10px 16px;border-radius:10px;background:#f3f1ec;color:#1b1a18;font:700 24px/1 -apple-system,"Segoe UI",Arial,sans-serif;box-shadow:0 4px 0 #b9b4aa';
    keys.append(el);
  });
  const label = document.createElement('div');
  label.textContent = 'opens the side panel (Option+Shift+S on a Mac)';
  hint.append(keys, label);
  document.body.append(hint);
}

/**
 * A drawing of Chrome's right-click menu with the extension's "Summarize for…" item; step 1 shows
 * the menu, step 2 opens the submenu on "Child". The real menu is native and not recorded.
 */
function showContextMenu({ readers, step }) {
  document.getElementById('tldr-demo-menu')?.remove();
  const root = document.createElement('div');
  root.id = 'tldr-demo-menu';
  root.style.cssText = 'position:fixed;left:300px;top:250px;z-index:2147483647;font:13px/1 -apple-system,"Segoe UI",Arial,sans-serif;color:#202124';
  const menu = (items, left, top) => {
    const m = document.createElement('div');
    m.style.cssText = `position:absolute;left:${left}px;top:${top}px;min-width:240px;background:#fff;border:1px solid #d0d0d0;border-radius:8px;padding:6px 0;box-shadow:0 6px 20px rgba(0,0,0,.25)`;
    for (const it of items) {
      if (it === '-') {
        const sep = document.createElement('div');
        sep.style.cssText = 'height:1px;background:#e3e3e3;margin:6px 0';
        m.append(sep);
        continue;
      }
      const row = document.createElement('div');
      row.style.cssText = `display:flex;justify-content:space-between;align-items:center;padding:8px 14px 8px 18px;${it.hot ? 'background:#e8eaed;' : ''}${it.dim ? 'color:#9aa0a6;' : ''}`;
      const l = document.createElement('span');
      l.textContent = it.label;
      row.append(l);
      if (it.sub) {
        const arrow = document.createElement('span');
        arrow.textContent = '▸';
        arrow.style.cssText = 'margin-left:24px;color:#5f6368';
        row.append(arrow);
      }
      m.append(row);
    }
    return m;
  };
  const cursor = (left, top) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.style.cssText = `position:absolute;left:${left}px;top:${top}px;filter:drop-shadow(0 1px 1px rgba(0,0,0,.5))`;
    svg.innerHTML = '<path d="M5 3l14 9-6 1 3.5 7-2.5 1.2L10.5 14 6 18z" fill="#fff" stroke="#000" stroke-width="1.5" stroke-linejoin="round"/>';
    return svg;
  };
  const main = [
    { label: 'Back' },
    { label: 'Forward', dim: true },
    { label: 'Reload' },
    '-',
    { label: 'Save As…' },
    { label: 'Print…' },
    { label: 'Cast…' },
    { label: 'Search with Google' },
    '-',
    { label: 'Summarize for…', sub: true, hot: true },
    '-',
    { label: 'View Page Source' },
    { label: 'Inspect' },
  ];
  root.append(menu(main, 0, 0));
  if (step >= 2) {
    root.append(menu(readers.map((name) => ({ label: name, hot: name === 'Child' })), 244, 232), cursor(300, 250));
  } else {
    root.append(cursor(120, 252));
  }
  document.body.append(root);
}

// ---------- composition ----------

function compose({ sitePath, panelPath, panelDelay, panelShownAt, boxes }) {
  const ffmpeg = FFMPEG;
  // Playwright pads each page's frames to the frame size at the top-left; crop each back to its own width.
  const even = (n) => Math.min(Math.floor(n / 2) * 2, FRAME.width);
  const h = even(Math.min(boxes.site.height, boxes.panel.height, FRAME.height));
  const siteW = even(boxes.site.width);
  const panelW = even(Math.min(boxes.panel.width, FRAME.width - siteW));
  const end = captions.length ? (captions.at(-1).end ?? captions.at(-1).start + 5) : 0;
  const fade = (secs) => `fade=t=in:st=0:d=0.5,fade=t=out:st=${(secs - 0.6).toFixed(2)}:d=0.6`;
  // The panel's recording runs from panelDelay; show it from panelShownAt (dark until then).
  const shown = Math.max(panelShownAt ?? panelDelay, panelDelay);
  const filters = [
    `[0:v]crop=${siteW}:${h}:0:0[a]`,
    `[1:v]crop=${panelW}:${h}:0:0,trim=start=${(shown - panelDelay).toFixed(2)},setpts=PTS-STARTPTS,tpad=start_duration=${shown.toFixed(2)}:color=${THEME.bg}[b]`,
    `[a][b]hstack=inputs=2:shortest=1,pad=${FRAME.width}:${FRAME.height}:(ow-iw)/2:(oh-ih)/2:color=${THEME.bg}[v0]`,
  ];
  // Slides: a plain background with text, before and after the recording.
  const slide = (label, sl) => `color=c=${THEME.bg}:s=${FRAME.width}x${FRAME.height}:d=${sl.seconds}:r=25,${slideFilters(sl).join(',')},${fade(sl.seconds)}[${label}]`;
  filters.push(...SLIDES.before.map((sl, i) => slide(`before${i}`, sl)), ...SLIDES.after.map((sl, i) => slide(`after${i}`, sl)));
  let last = 'v0';
  let n = 0;
  const overlay = (filter) => {
    const next = `v${++n}`;
    filters.push(`[${last}]${filter}[${next}]`);
    last = next;
  };
  const between = (c) => `enable='between(t,${c.start.toFixed(2)},${(c.end ?? c.start + 5).toFixed(2)})'`;
  // Chapter label, top left, for the whole run of captions that share it.
  const chapters = [];
  for (const c of captions) {
    const cur = chapters.at(-1);
    if (cur && cur.chapter === c.chapter) cur.end = c.end;
    else chapters.push({ chapter: c.chapter, start: c.start, end: c.end });
  }
  chapters.forEach((ch, i) => {
    overlay(text(`${i + 1} / ${chapters.length}   ${ch.chapter}`, { size: 20, color: THEME.white, x: 22, y: 18, bold: true, extra: `:box=1:boxcolor=${THEME.bg}@0.88:boxborderw=10:${between(ch)}` }));
  });
  // Captions, wrapped, centred over the page side so they never cover the panel.
  for (const c of captions) {
    overlay(text(wrap(c.text, 50), { size: 24, color: THEME.white, x: `(${siteW}-text_w)/2`, y: 'h-th-30', extra: `:line_spacing=7:box=1:boxcolor=black@0.72:boxborderw=14:${between(c)}` }));
  }
  const order = [...SLIDES.before.map((_, i) => `[before${i}]`), '[main]', ...SLIDES.after.map((_, i) => `[after${i}]`)];
  filters.push(`[${last}]fps=25,format=yuv420p,${fade(end + 0.3)}[main]`, `${order.join('')}concat=n=${order.length}:v=1:a=0[out]`);
  // Narration: each clip starts where its caption or slide starts on the final timeline.
  const beforeSeconds = SLIDES.before.reduce((sum, sl) => sum + sl.seconds, 0);
  const mainSeconds = end + 0.3;
  const cues = [];
  let at = 0;
  for (const sl of SLIDES.before) {
    if (sl.audio) cues.push({ at: at + 0.4, file: sl.audio.file });
    at += sl.seconds;
  }
  for (const c of captions) if (c.audio) cues.push({ at: beforeSeconds + c.start, file: c.audio.file });
  at = beforeSeconds + mainSeconds;
  for (const sl of SLIDES.after) {
    if (sl.audio) cues.push({ at: at + 0.4, file: sl.audio.file });
    at += sl.seconds;
  }
  const inputs = ['-i', sitePath, '-i', panelPath];
  const audioMaps = [];
  if (cues.length) {
    cues.forEach((cue, i) => {
      inputs.push('-i', cue.file);
      filters.push(`[${i + 2}:a]aformat=sample_rates=48000:channel_layouts=mono,adelay=${Math.round(cue.at * 1000)}:all=1[n${i}]`);
    });
    // Pad or trim the mix to the video's length; `-shortest` would not stop an open-ended pad.
    const total = beforeSeconds + mainSeconds + SLIDES.after.reduce((sum, sl) => sum + sl.seconds, 0);
    filters.push(`${cues.map((_, i) => `[n${i}]`).join('')}amix=inputs=${cues.length}:normalize=0:duration=longest,apad=whole_dur=${total.toFixed(2)},atrim=0:${total.toFixed(2)}[aout]`);
    audioMaps.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '128k');
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  execFileSync(
    ffmpeg,
    ['-y', ...inputs, '-filter_complex', filters.join(';'), '-map', '[out]', ...audioMaps, '-r', '25', '-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  const mb = (fs.statSync(OUT).size / 1048576).toFixed(1);
  console.log(`\nwrote ${OUT} (${mb} MB; recording ${end.toFixed(0)} s plus slides${cues.length ? `, ${cues.length} narration clips` : ''})`);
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
