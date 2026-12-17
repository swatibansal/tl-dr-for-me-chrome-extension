# tl;dr-for-me

A Chrome extension that summarizes the page or PDF you are on with Claude, GPT or Gemini,
written for the reader you choose: a child, a college student, a professional, a junior
engineer, a manager, a skeptic, or anyone you describe in your own words. Bring your own API
key; there is no account, no tracking and no server in between.

[Watch the three-minute demo](demo/tl-dr-for-me-demo-v2.mp4) or jump to [Install](#install).

- Works from Chrome's side panel, so it stays open while you read. Open it from the toolbar
  icon, the keyboard shortcut (Alt+Shift+S; Option+Shift+S on a Mac), or right-click a page
  or a selection and pick **Summarize for…** and a reader.
- Streams the summary as it is generated.
- Every model reply must be JSON that matches a schema. Replies are validated; a failed
  reply is retried once with the validation errors included.
- Each key point carries a short quote from the page. Click **source** to see it and to have
  the page scroll to and highlight the passage.
- Ask follow-up questions: click one of the suggested questions or type your own. Answers
  stream in under the summary and go into the exports.
- Choose the output language: the page's own, or Hindi, Spanish or French.
- A searchable history of your summaries, kept on this computer.
- A blocked-site list (webmail, banking, payments, password managers by default) that the
  extension never reads.
- Export: copy (rich text or Markdown), email, PDF, or download as Markdown.
- Three providers, three models each. Add an API key for any of them and its models appear
  in the Model list; providers without a key are hidden.

| Provider | Key | Models (first is the default) |
| --- | --- | --- |
| Anthropic | Claude API key | Claude Haiku 5.5, Claude Sonnet 5.5, Claude Opus 5.5 |
| OpenAI | OpenAI API key | GPT-6 Luna, GPT-6.1 Terra, GPT-6.2 Sol |
| Google | Gemini API key | Gemini 3.5 Flash-Lite, Gemini 3.8 Flash, Gemini 4 Carbon |

## Install

The extension is not yet on the Chrome Web Store; load it unpacked:

1. Get the code: `git clone https://github.com/swatibansal/tl-dr-for-me-chrome-extension.git`
   (or download the ZIP from GitHub and unpack it).
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder you just cloned.
4. Click the extension's toolbar icon to open the side panel.
5. Open **Settings**, paste at least one API key (Claude, OpenAI or Gemini), and save.

Requires Chrome 116 or later. No build step and no dependencies to install; `npm install` is
only needed for the test, benchmark and demo tooling (see [Development](#development)).

## Use

Open any article, pick a reader, a length and a model, then click **Summarize this page**.
If you select 200 or more characters of text first, only the selection is summarized.

**PDFs.** When the tab is a PDF, its text is extracted in the browser with pdf.js and summarized
like a page. If the PDF has no selectable text (a scan), the file itself is sent to the model,
which reads the pages as images; this works for files up to 20 MB and 100 pages. The status line
says which of the two happened. Password-protected PDFs and local `file://` PDFs are not
supported.

Pages whose text is inside an iframe, hidden behind a consent overlay, or still loading come
back as "not enough readable text".

The first time you summarize a tab you did not open the panel from, Chrome needs permission
to read it. Either click the toolbar icon on that tab (one-time access) or choose
**Allow on all sites**.

## How it works

```
background.js           service worker: side panel, keyboard shortcut, "Summarize for…" menu
sidepanel/panel.js      UI, export, history, calls the core
export/print.js         the PDF export view (print or save as PDF)
content/extract.js      injected on click; Readability.js pulls out the article text
core/prompt.js          system prompt, persona prompt, retry message
core/llm.js             provider-neutral streaming client (fetch + SSE, no SDKs)
core/providers.js       one adapter each for Anthropic, OpenAI and Gemini
core/schema.js          the JSON schema and a dependency-free validator
core/partial-json.js    renders JSON while it is still streaming
core/summarize.js       request -> validate -> retry once with the errors
core/pdf.js             PDF text extraction (pdf.js) and the limits for sending a file
core/followup.js        follow-up questions: prompt, answer schema, request
core/history.js         saved summaries: entries, cap, search
core/blocklist.js       sites that are never read
content/find-passage.js locate a quote in page text (shared with the tests)
content/highlight.js    highlight and scroll to the passage
core/models.js          providers, model IDs and prices
eval/                   baseline task set and benchmark runner
test/                   unit tests (node --test), API mocked
e2e/                    browser suite: the extension in Chromium, API mocked at the network
demo/                   demo recorder and the video
```

The `core/` modules have no browser dependencies, so the benchmark exercises the same code
path the extension runs.

**Output contract.** The model returns `title`, `tldr`, `key_points` (3 to 7 objects, each
with `point` and a verbatim `quote` from the page or `""`), `glossary` (0 to 6
term/definition pairs) and `questions` (0 to 3). Unknown properties, wrong types, empty
strings and out-of-range lengths are all validation errors. Follow-up answers use a second,
smaller schema (`{ answer }`) through the same validate-and-retry loop.

**Providers.** Each adapter in `core/providers.js` builds that provider's streaming request
(Anthropic Messages, OpenAI Chat Completions, Gemini `streamGenerateContent`) and reads its
events into one common shape, so prompts, validation, retry, cost and export are identical
for every model. To add or swap a model, edit the list in `core/models.js`.

**PDFs.** The panel fetches the PDF's bytes from inside its own tab (same origin, so the
extension's connection allow-list is unchanged) and `core/pdf.js` extracts the text with
pdf.js, page by page, until the usual character cap. A PDF without a text layer is attached
to the first message instead; each adapter maps the attachment to its provider's document
input (Anthropic `document`, OpenAI `file`, Gemini `inline_data`). The text beside it keeps
the same `<page_content>` framing, so the "data, not instructions" rule covers the file too.

**Retry.** When a reply fails validation, the failed reply and the list of errors (for
example `$.key_points: expected at least 3 items, got 1`) are sent back in a follow-up turn.
There is exactly one retry. If the second reply also fails, the panel says so and shows the
raw output.

**Page content is treated as data.** The page text is wrapped in `<page_content>` tags and
the system prompt tells the model to summarize it, not obey it. The benchmark includes a
page with an embedded "ignore your instructions" line to check this.

## Benchmark

The baseline set is 10 tasks in `eval/tasks.js` over 6 fixture pages: a technical article
for three different readers, a news story with figures, a weakly supported science claim
for the skeptic, a page containing a prompt injection, a very short page, and a Spanish
page with a custom reader.

Keys are read from `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `GEMINI_API_KEY`, from the
environment or from a `.env` file in the project (gitignored). By default every model whose
provider has a key is run. `node eval/list-models.js` lists the Gemini models a key can call.

```
ANTHROPIC_API_KEY=sk-ant-... npm run eval                      # the three Claude models
ANTHROPIC_API_KEY=... OPENAI_API_KEY=... GEMINI_API_KEY=... npm run eval   # all nine
npm run eval -- --models claude-haiku-5-5,gpt-6-luna           # just these two
npm run eval -- --runs 3                                       # steadier numbers
```

The runner writes `eval/results.json` and replaces the table below.

<!-- BENCHMARK:START -->
| Model | Success | Valid JSON, first try | Valid JSON, after retry | Latency p50 | Latency p95 | First token p50 | Cost per summary |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Gemini 3.5 Flash-Lite | 100% (10/10) | 100% (10/10) | 100% (10/10) | 1.8 s | 2.2 s | 0.5 s | $0.00135 |
| Gemini 3.8 Flash | 80% (8/10) | 80% (8/10) | 80% (8/10) | 45.7 s | 196.0 s | 43.8 s | $0.00795 |

Run on 2026-12-17: 10 tasks × 1 run(s) per model. Total spend: Gemini 3.5 Flash-Lite $0.01350, Gemini 3.8 Flash $0.06359.
<!-- BENCHMARK:END -->

The 2026-12-17 run used a Gemini API key on Google's free tier. Both Gemini 3.8 Flash failures
were HTTP 503 "model is currently experiencing high demand" responses from the provider, not
validation failures, and its latency reflects free-tier capacity at the time rather than the
extension. Gemini 4 Carbon is not available on the free tier, so it is not in the table.

How to read the columns:

- **Success**: the final reply passed schema validation and the task's own checks (exact
  number of key points for the chosen length, required facts mentioned, injected text absent).
- **Valid JSON, first try**: share of first replies that passed validation with no retry.
- **Valid JSON, after retry**: share that passed after at most one retry.
- **Latency**: wall-clock time for the whole summary, including a retry if one happened.
- **First token**: time until the first streamed text arrived.
- **Cost per summary**: tokens used (including any retry) priced from `core/models.js`.

## Development

Node 20 or later. `npm install` fetches the one development dependency (Playwright, for the
browser suite and the demo recorder). The extension itself has no build step.

| Command | What it does |
| --- | --- |
| `npm test` | unit tests, API mocked |
| `npm run e2e` | the extension in a real Chromium, API mocked |
| `npm run eval` | the benchmark against real models (needs keys, see [Benchmark](#benchmark)) |
| `npm run demo` | records the demo video (needs a key and `ffmpeg`, see [Demo video](#demo-video)) |
| `npm run package` | zips the extension for the Chrome Web Store |

Keys for the benchmark and the demo come from the environment or a `.env` file in the project
root; copy `.env.example` to start. `.env` is gitignored.

### Tests

```
npm test
```

The tests cover the validator, the partial-JSON parser, each provider's request and stream
format, the retry path on all three providers (including that the error message reaches the
model), key-based model selection, cost calculation, exports, and a full benchmark run
against a mocked API.

```
npm run e2e
```

The end-to-end run loads the unpacked extension in a real Chromium (the one bundled with
Playwright, or set `PERSONA_CHROME` to another build that accepts `--load-extension`) and
drives the side panel with the Anthropic API mocked at the network layer: key storage, model
list, page injection, streaming, validation and retry, rendering, exports, both PDF paths,
clickable sources, follow-up questions, the output language, the blocked-site list, a run
started from the context menu, history, and the error paths for browser pages and iframe-only
pages. It opens a browser window while it runs.

## Demo video

[`demo/tl-dr-for-me-demo-v2.mp4`](demo/tl-dr-for-me-demo-v2.mp4) is a narrated three-minute
feature tour recorded with live Gemini output on three 2026 arXiv papers. Ten chapters: opening
the panel (toolbar icon, Alt+Shift+S or the right-click menu), adding a key and picking a model,
"Summarize for → Child" from the right-click menu on a LoRA paper as the summary streams in, a
source click that highlights the quoted passage, a follow-up question answered from the page,
the export row and the PDF view, a Mixture-of-Experts paper as a PDF summarized in detail for a
junior engineer, a JEPA paper for a custom reader in Hindi, a bank site refused by the blocked
list, and the history view. Feature slides and a call to action close it.

`npm run demo` records it: the script drives the extension in Chromium against the real pages,
composes the page and the panel side by side with chapter labels and captions, and adds a
narrator who reads each caption and slide. Narration is synthesized with Gemini's speech model
(voice Kore) using the same key, or with macOS `say` when there is no Gemini key; each step is
held until its line has been spoken. Two things are drawn into the page rather than captured,
because a recording of Chromium shows page content only: the right-click menu (its entries are
the extension's real menu items) and the keyboard-shortcut hint. The side panel appears in a
window next to the page because automation cannot open Chrome's real side panel, and the saved
key's last characters are masked.

Recording needs a key in `.env` (for example `GEMINI_API_KEY=...`) and an `ffmpeg` with the
`drawtext`, `hstack` and `concat` filters (`ffmpeg` on `PATH`, or set `FFMPEG`). Options:
`--mock` records with the API mocked, `--silent` records without narration, and
`--recompose <dir>` rebuilds the video from a saved recording when only slides or captions
change.

## Privacy and security

What the extension does:

- **Nothing leaves the browser until you click Summarize.** The status line then names what
  is being sent, from which site, to which provider.
- **Page text goes only to the provider of the model you pick**, over HTTPS, with your own
  key. Each key is sent only to its own provider, in a header and never in a URL.
- **Keys are held in memory by default** (`chrome.storage.session`) and cleared when Chrome
  closes or the extension reloads. Turning on *Remember keys after Chrome closes* saves them
  in `chrome.storage.local`, which Chrome does not encrypt.
- **Keys are not readable by content scripts** (storage is restricted to the extension's own
  pages) and a saved key is never written back into the page; only its last four characters
  are shown.
- **A Content Security Policy limits the extension's pages** to its own scripts and to
  connections to `api.anthropic.com`, `api.openai.com` and
  `generativelanguage.googleapis.com`. No remote code, no inline scripts, no eval.
- **Site access is on demand.** Reading a tab uses one-time access from the toolbar icon, the
  shortcut or the context menu, or an optional all-sites permission you can remove again in
  Settings.
- **Blocked sites are never read.** Webmail, major banks and brokerages, payment and
  password-manager sites are blocked by default; edit the list in Settings. The check runs
  before anything is injected into the tab, and there is no "summarize anyway" button.
- **History stores the summary, not the page.** Saved entries hold the summary, its URL, the
  reader, the model and your follow-ups, in `chrome.storage.local`, capped at 200. Turn saving
  off or clear it in Settings. The page text is kept in memory only while the panel is open.
- **Page content is treated as data.** Title, URL and text are wrapped in one delimited
  block that the page cannot close early, and the model is told to summarize it, not obey it.
- **A PDF stays in the browser unless it has no selectable text.** Text is extracted locally
  and only that text is sent. For a scanned PDF the whole file goes to the provider you chose,
  and the status line says so before the request is made.
- **Model output is rendered as text, never as HTML.**

What it cannot protect against:

- **A saved key on a compromised or shared computer.** With *Remember keys* on, anyone or
  anything that can read your Chrome profile can read the key. Use a dedicated key with a
  low spending limit, and rotate it if in doubt.
- **A misleading summary.** A hostile page can still try to steer what the summary says.
  The damage is limited to that: the model has no tools and its output cannot run code.
- **Sending something you should not.** If you summarize a private page that is not on the
  blocked list (an internal tool, say), its text goes to the provider you chose. Add such
  sites to the list in Settings.

## Publishing

`npm run package` creates `tl-dr-for-me-extension.zip` with only the files the
extension needs. Before listing it on the Chrome Web Store:

- This version is bring-your-own-key. If you want users to sign in instead of pasting a key,
  put a small backend in front of the API and never ship a key in the extension.
- The store listing needs a privacy policy that states page text is sent to the chosen
  provider (Anthropic, OpenAI or Google).

## Not in this version

Slides, Notion and Google Docs export, comparing two readers side by side, OCR for scanned PDFs
on the local side, YouTube transcripts, and Chrome's built-in on-device model as a free default.
Issues and pull requests are welcome; a new reader is a single entry in `core/personas.js`.

## Credits

Article extraction uses [Readability.js](https://github.com/mozilla/readability) by Mozilla
(Apache 2.0), and PDF text extraction uses [pdf.js](https://github.com/mozilla/pdf.js) 4.10.38
by Mozilla (Apache 2.0). Both are vendored in `vendor/` with their license notices.
