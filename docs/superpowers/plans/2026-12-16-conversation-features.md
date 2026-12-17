# Conversation features implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Blocked-site list, output language, follow-up questions, context menu and shortcut, saved history, clickable sources.

**Architecture:** Pure modules in `core/` with Node tests; the panel wires them; two classic content scripts for highlighting; the e2e suite proves each in Chromium.

**Tech Stack:** Chrome MV3, ES modules, `node --test`, playwright-core.

Spec: `docs/superpowers/specs/2026-12-16-conversation-features-design.md`. Each task: write the failing test, see it fail, implement, see it pass, commit.

### Task 1: Blocked-site list
- Create `core/blocklist.js` (`DEFAULT_BLOCKED_SITES`, `normalizeSite`, `isBlocked`) and `test/blocklist.test.js`.
- Panel: `blockedSites` state, Settings textarea + Save + Reset, check in `run()` before injection and after extraction when the URL was unknown.
- Commit: "Add a blocked-site list that is never read".

### Task 2: Output language
- `LANGUAGES` in `core/personas.js`; `buildUserMessage` accepts `language`; system prompt sentence. Tests in `test/core.test.js`.
- Panel: Language select beside Length, stored as `language`, passed to `summarize`.
- Commit: "Add an output language setting".

### Task 3: requestJson and follow-up questions
- Extract `requestJson` in `core/summarize.js`; `summarize` calls it. Existing tests stay green.
- Create `core/followup.js` with `ANSWER_SCHEMA`, `buildAnswerSystemPrompt`, `buildAnswerMessage`, `answerQuestion`. Tests: message contains page_content, summary, prior turns, question and language; `answerQuestion` validates and retries once.
- Exports: `meta.thread` -> "Follow-up" section in Markdown, plain text and HTML. Tests.
- Panel: questions as buttons, ask form, thread rendering with streaming, exports and `state.last.thread`.
- Commit: "Answer follow-up questions about the page".

### Task 4: Context menu and shortcut
- Manifest: `contextMenus`, `commands`. `background.js`: menu build/rebuild, click handler writing `pendingRun`.
- Panel: `extractPage(tabId)`, consume `pendingRun` on load and on change.
- Commit: "Add a Summarize for… context menu and a keyboard shortcut".

### Task 5: Saved history
- Create `core/history.js` (`entryFrom`, `addEntry`, `searchEntries`) and `test/history.test.js`.
- Panel: History view, search, open, delete, clear; save on completion and after each answer; Settings toggle `saveHistory`.
- Commit: "Save a searchable history of summaries".

### Task 6: Clickable sources
- Schema: `key_points` items `{ point, quote }`; prompt guidance; fixtures (`test/helpers.js`, `e2e/stage.js`, eval test) and exports updated; tests updated and extended.
- Create `content/find-passage.js` (classic, `findPassage`) with `test/passage.test.js` loading it through `node:vm`; `content/highlight.js`.
- Panel: source buttons, quote display, two-step injection, status when not found.
- Commit: "Add clickable sources for key points".

### Task 7: Browser suite
- Add checks for each feature to `e2e/panel.e2e.js` (blocked site, language line, follow-up, pendingRun, history, source highlight). Run `npm run e2e`.
- Commit: "Cover the new features in the e2e suite".

### Task 8: Docs and version
- README: features, output contract, permissions, privacy (history, blocked list), shortcut. Version 1.4.0 in manifest, package.json, package-lock.json.
- Commit: "Document the new features and bump to 1.4.0".
