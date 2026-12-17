# Follow-ups, sources, history, blocked sites, language, quick access

Date: 2026-12-16. Status: approved.

Six features agreed in one design pass. Each keeps the existing pipeline (prompt -> schema
validation -> one retry -> cost) and the privacy posture (nothing read or sent without a click,
keys never leave the browser, page text never stored).

## 1. Blocked-site list

- `core/blocklist.js`: `DEFAULT_BLOCKED_SITES` (webmail, major US banks and brokerages, payment,
  password managers, health portals), `normalizeSite(input)` (hostname, lowercase, no scheme,
  path or leading `www.`), `isBlocked(url, sites)` (hostname equals a site or is a subdomain).
- Stored as `blockedSites` in `chrome.storage.local`; absent means the defaults.
- Settings: a textarea, one site per line, Save and "Reset to defaults".
- `run()` checks the tab URL before any injection. If the URL is unknown (no host permission)
  the page is extracted and then discarded if blocked; nothing is ever sent. Message: "This site
  is on your blocked list, so nothing was read. Manage the list in Settings." No override button.

## 2. Output language

- `LANGUAGES` in `core/personas.js`: `auto` (Same as page), `hi` Hindi, `es` Spanish, `fr` French.
- `buildUserMessage` adds `Output language: <name>.` for non-auto; the system prompt says that line
  overrides the "same language as the page" default. Follow-up answers use the same setting.
- A Language select beside Length; stored as `language`.

## 3. Follow-up questions

- `core/summarize.js` gains `requestJson({ apiKey, model, system, messages, schema, ... })`, the
  validate-and-retry-once loop extracted from `summarize`, which now calls it.
- `core/followup.js`: `ANSWER_SCHEMA` (`{ answer: string 1..1500 }`), `buildAnswerSystemPrompt()`,
  `buildAnswerMessage({ page, summary, thread, question, language })` (page inside
  `<page_content>`, the summary JSON, prior questions and answers, then the question), and
  `answerQuestion(...)` returning the same shape as `summarize`.
- Panel: each suggested question is a button; an "Ask about this page" input accepts a typed
  question. Answers stream (partial JSON `answer`) into a thread under the summary. The thread is
  part of `state.last` and of exports ("Follow-up" section) and history.
- Page text stays in memory for the session only.

## 4. Right-click menu and keyboard shortcut

- Manifest: `contextMenus` permission; `commands._execute_action` with `Alt+Shift+S`.
- `background.js` builds "Summarize for…" with one child per persona (built-in plus custom from
  storage, rebuilt on change), contexts `page` and `selection`. On click: open the side panel for
  that tab, then write `pendingRun: { tabId, personaId, at }` to `chrome.storage.session`.
- Panel: on load and on `storage.onChanged`, consume `pendingRun`, select the persona, run.
  `extractPage` accepts an explicit tab id.

## 5. Saved history

- `core/history.js` (pure): `entryFrom({ summary, meta, thread })`, `addEntry(list, entry, max =
  200)` (newest first), `searchEntries(list, query)` (title, URL, reader, tldr, points, questions,
  answers).
- Stored as `history` in `chrome.storage.local`; `saveHistory` boolean, default true.
- Panel: a History link in the header opens a list with a search box; entries show title, host,
  reader and date, with Open and Delete; "Clear history". Opening an entry renders it with exports
  working; asking is disabled with a hint since the page text is not stored. Settings toggle to
  stop saving.

## 6. Clickable sources

- Output contract change: `key_points` items become `{ point: string 1..400, quote: string 0..300 }`.
  `quote` is a short verbatim excerpt from the page that supports the point, or empty.
- Panel: a point with a quote gets a "source" button. Click: show the quote under the point and,
  if the summarized tab is still on the same http(s) URL and is not a PDF, inject the passage
  finder and highlighter: `content/find-passage.js` (classic script, `findPassage(text, quote)`:
  exact match after whitespace normalisation, then the first 8 words, then the first 5) and
  `content/highlight.js` (walks text nodes, builds a Range, uses `CSS.highlights` with an injected
  `::highlight` rule, scrolls it into view). The quote is passed in a first injection that sets a
  variable in the isolated world. Result reported in the status line when nothing was found.
- Exports: Markdown and HTML carry the quote under each point; plain text does not. Benchmark
  checks and fixtures move to the new shape.

## Testing

Unit: blocklist, language line, requestJson and followup prompt/schema, history functions,
findPassage, schema and exports with the new key-point shape. Browser suite: blocked site,
language line in the request, follow-up click and typed question with mocked answers, a
pendingRun written from the service worker, history search and reopen, source click
highlighting the article page. Version 1.4.0.
