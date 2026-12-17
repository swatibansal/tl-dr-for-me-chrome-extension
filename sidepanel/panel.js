import { PROVIDERS, getModel, modelsFor, providersWithKeys, pickModel } from '../core/models.js';
import { BUILT_IN_PERSONAS, LENGTHS, LANGUAGES, customPersona } from '../core/personas.js';
import { summarize } from '../core/summarize.js';
import { answerQuestion } from '../core/followup.js';
import { friendlyError } from '../core/llm.js';
import { truncatePage } from '../core/prompt.js';
import { toMarkdown, toPlainText, toHtml, toMailto, safeFilename, pointText, quoteText } from '../core/export.js';
import { PDF_LIMITS, extractPdfText, checkPdfLimits, fileNameFromUrl, base64ToBytes } from '../core/pdf.js';
import { DEFAULT_BLOCKED_SITES, normalizeSite, isBlocked } from '../core/blocklist.js';
import { entryFrom, addEntry, searchEntries } from '../core/history.js';

const $ = (id) => document.getElementById(id);
const MIN_PAGE_CHARS = 200;
const MIN_SELECTION_CHARS = 200;
const SITE_ORIGINS = ['http://*/*', 'https://*/*'];

const state = {
  keys: {}, // { anthropic, openai, google } -> API key
  remember: false, // false: keys live in memory (storage.session); true: saved on disk (storage.local)
  model: null, // null until at least one key is saved
  preferredModel: null, // last model the user picked, kept even if its key is removed
  length: 'medium',
  language: 'auto', // output language code from LANGUAGES
  personaId: 'professional',
  custom: [], // free-text descriptions of user-defined readers
  blockedSites: [...DEFAULT_BLOCKED_SITES], // hostnames the extension never reads
  history: [], // saved summaries, newest first (core/history.js)
  saveHistory: true,
  controller: null, // AbortController while a request is running
  last: null, // { summary, meta, page, thread } of the most recent valid summary; page text stays in memory only
};

init();

async function init() {
  const saved = await chrome.storage.local.get(['keys', 'apiKey', 'rememberKeys', 'model', 'length', 'personaId', 'custom', 'blockedSites', 'language', 'history', 'saveHistory']);
  const onDisk = saved.keys && typeof saved.keys === 'object' ? saved.keys : {};
  if (saved.apiKey && !onDisk.anthropic) onDisk.anthropic = saved.apiKey; // v1.0 stored one Claude key here
  // Keys already saved on disk by an earlier version stay there until the user decides otherwise.
  state.remember = saved.rememberKeys === true || (saved.rememberKeys === undefined && Object.keys(onDisk).length > 0);
  if (state.remember) {
    state.keys = onDisk;
  } else {
    const inMemory = (await chrome.storage.session.get('keys')).keys;
    state.keys = inMemory && typeof inMemory === 'object' ? inMemory : {};
  }
  if (saved.apiKey || saved.rememberKeys === undefined) await persistKeys();
  state.preferredModel = saved.model || null;
  state.length = LENGTHS[saved.length] ? saved.length : 'medium';
  state.language = LANGUAGES[saved.language] ? saved.language : 'auto';
  state.custom = Array.isArray(saved.custom) ? saved.custom : [];
  state.personaId = saved.personaId || 'professional';
  if (!findPersona(state.personaId)) state.personaId = 'professional';
  if (Array.isArray(saved.blockedSites)) state.blockedSites = saved.blockedSites;
  if (Array.isArray(saved.history)) state.history = saved.history;
  state.saveHistory = saved.saveHistory !== false;

  renderKeyFields();
  renderModels();
  fillSelect($('length'), Object.entries(LENGTHS).map(([id, l]) => [id, l.label]), state.length);
  fillSelect($('language'), Object.entries(LANGUAGES).map(([id, l]) => [id, l.label]), state.language);
  renderPersonas();

  if (!state.model) toggleSettings(true);

  $('settingsToggle').addEventListener('click', () => toggleSettings($('settings').hidden));
  $('historyToggle').addEventListener('click', () => toggleHistory($('history').hidden));
  $('historySearch').addEventListener('input', () => renderHistory());
  $('clearHistory').addEventListener('click', () => {
    state.history = [];
    persist({ history: [] });
    renderHistory();
  });
  $('saveHistory').checked = state.saveHistory;
  $('saveHistory').addEventListener('change', (e) => persist({ saveHistory: (state.saveHistory = e.target.checked) }));
  $('keysForm').addEventListener('submit', saveKeys);
  $('remember').addEventListener('change', async (e) => {
    state.remember = e.target.checked;
    await persistKeys();
    renderRememberHint();
  });
  $('revoke').addEventListener('click', revokeSiteAccess);
  renderBlockedSites();
  $('saveBlocked').addEventListener('click', saveBlockedSites);
  $('resetBlocked').addEventListener('click', () => {
    state.blockedSites = [...DEFAULT_BLOCKED_SITES];
    persist({ blockedSites: state.blockedSites });
    renderBlockedSites();
    $('blockedStatus').textContent = 'Reset to the default list.';
  });
  $('remember').checked = state.remember;
  renderRememberHint();
  refreshSiteAccess();
  $('model').addEventListener('change', (e) => {
    state.model = state.preferredModel = e.target.value;
    persist({ model: state.model });
  });
  $('length').addEventListener('change', (e) => persist({ length: (state.length = e.target.value) }));
  $('language').addEventListener('change', (e) => persist({ language: (state.language = e.target.value) }));
  $('customForm').addEventListener('submit', addCustomPersona);
  $('go').addEventListener('click', () => run());
  $('stop').addEventListener('click', () => state.controller && state.controller.abort());
  $('grant').addEventListener('click', grantAccess);
  $('copy').addEventListener('click', copyRich);
  $('copyMd').addEventListener('click', copyMarkdown);
  $('email').addEventListener('click', emailSummary);
  $('pdf').addEventListener('click', openPrintView);
  $('download').addEventListener('click', downloadMarkdown);
  $('askForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('askInput').value.trim();
    if (q) ask(q);
  });

  // A "Summarize for…" context-menu click opens the panel and leaves a request in session storage.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.pendingRun && changes.pendingRun.newValue) consumePendingRun();
  });
  consumePendingRun();
}

async function consumePendingRun() {
  const { pendingRun } = await chrome.storage.session.get('pendingRun');
  if (!pendingRun || Date.now() - pendingRun.at > 60_000) return;
  await chrome.storage.session.remove('pendingRun');
  if (findPersona(pendingRun.personaId)) {
    state.personaId = pendingRun.personaId;
    persist({ personaId: state.personaId });
    renderPersonas();
  }
  run({ tabId: pendingRun.tabId });
}

// ---------- settings ----------

function persist(values) {
  return chrome.storage.local.set(values);
}

function toggleSettings(open) {
  $('settings').hidden = !open;
  $('settingsToggle').setAttribute('aria-expanded', String(open));
  if (open) toggleHistory(false);
}

// ---------- history ----------

function toggleHistory(open) {
  $('history').hidden = !open;
  $('historyToggle').setAttribute('aria-expanded', String(open));
  if (open) {
    toggleSettings(false);
    renderHistory();
    $('historySearch').focus();
  }
}

function renderHistory() {
  const entries = searchEntries(state.history, $('historySearch').value);
  $('historyEmpty').hidden = entries.length > 0;
  $('historyEmpty').textContent = state.history.length ? 'No saved summaries match.' : 'No saved summaries yet.';
  $('historyList').replaceChildren(
    ...entries.map((e) => {
      const li = document.createElement('li');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'open';
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = e.title;
      const m = document.createElement('span');
      m.className = 'm';
      m.textContent = [e.host, e.persona, new Date(e.at).toLocaleString()].filter(Boolean).join(' · ');
      open.append(t, m);
      open.addEventListener('click', () => openHistoryEntry(e));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'delete';
      del.textContent = '×';
      del.setAttribute('aria-label', `Delete "${e.title}" from history`);
      del.addEventListener('click', () => {
        state.history = state.history.filter((x) => x.id !== e.id);
        persist({ history: state.history });
        renderHistory();
      });
      li.append(open, del);
      return li;
    }),
  );
}

/** Show a saved summary. Exports work; questions need the page, which is not stored. */
function openHistoryEntry(e) {
  if (state.controller) return;
  const thread = e.thread.map((t) => ({ ...t }));
  state.last = {
    summary: e.summary,
    meta: { persona: e.persona, url: e.url, model: e.model, thread },
    page: null,
    thread,
    historyId: e.id,
  };
  toggleHistory(false);
  $('access').hidden = true;
  $('rawWrap').hidden = true;
  render(e.summary, false);
  renderThread();
  $('exports').hidden = false;
  $('askForm').hidden = false;
  $('meta').textContent = `${e.model} · saved ${new Date(e.at).toLocaleString()}`;
  setStatus('Opened from history. Open the page and summarize it again to ask new questions.');
}

/** Save or update the current summary in history. */
function recordHistory() {
  if (!state.last || !state.saveHistory) return;
  const { summary, meta, thread } = state.last;
  const entry = entryFrom({ summary, meta, thread });
  if (state.last.historyId) entry.id = state.last.historyId;
  else state.last.historyId = entry.id;
  state.history = addEntry(state.history, entry);
  persist({ history: state.history });
}

/** Write keys to the chosen storage area and make sure no copy is left in the other one. */
async function persistKeys() {
  await chrome.storage.local.set({ rememberKeys: state.remember });
  if (state.remember) {
    await chrome.storage.local.set({ keys: state.keys });
    await chrome.storage.session.remove('keys');
  } else {
    await chrome.storage.session.set({ keys: state.keys });
    await chrome.storage.local.remove('keys');
  }
  await chrome.storage.local.remove('apiKey');
}

function renderRememberHint() {
  $('rememberHint').textContent = state.remember
    ? 'On: keys are saved on this computer, unencrypted, until you remove them.'
    : 'Off: keys are kept in memory only and cleared when Chrome closes or the extension reloads.';
}

function renderKeyFields() {
  const wrap = $('keyFields');
  wrap.replaceChildren();
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const saved = state.keys[id] || '';

    const label = document.createElement('label');
    label.htmlFor = `key-${id}`;
    label.textContent = p.keyLabel;

    // A saved key is never written back into the page; only its last four characters are shown.
    const input = document.createElement('input');
    input.id = `key-${id}`;
    input.type = 'password';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = saved ? `Saved, ends in ${saved.slice(-4)}` : p.keyPlaceholder;
    if (saved) input.title = 'Type a new key to replace the saved one.';

    const row = document.createElement('div');
    row.className = 'row';
    row.append(input);
    if (saved) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.id = `remove-${id}`;
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove ${p.keyLabel}`);
      remove.addEventListener('click', async () => {
        delete state.keys[id];
        await persistKeys();
        renderKeyFields();
        renderModels();
        $('keyStatus').textContent = `${p.keyLabel} removed.`;
      });
      row.append(remove);
    }

    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = `Get one at ${p.keyHelp}. Adds: ${modelsFor(id).map((m) => m.name).join(', ')}.`;

    const field = document.createElement('div');
    field.className = 'field';
    field.append(label, row, hint);
    wrap.append(field);
  }
}

/** Rebuild the Model list from the providers that have a key. */
function renderModels() {
  const select = $('model');
  select.replaceChildren();
  state.model = pickModel(state.preferredModel, state.keys);

  const providers = providersWithKeys(state.keys);
  if (!providers.length) {
    const o = document.createElement('option');
    o.textContent = 'Add an API key in Settings';
    o.value = '';
    select.append(o);
    select.disabled = true;
    return;
  }
  select.disabled = false;
  for (const id of providers) {
    const group = document.createElement('optgroup');
    group.label = PROVIDERS[id].name;
    for (const m of modelsFor(id)) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = m.label;
      o.selected = m.id === state.model;
      group.append(o);
    }
    select.append(group);
  }
}

async function saveKeys(e) {
  e.preventDefault();
  // An empty field keeps the key that is already saved; use Remove to delete one.
  for (const id of Object.keys(PROVIDERS)) {
    const value = $(`key-${id}`).value.trim();
    if (value) state.keys[id] = value;
  }
  await persistKeys();
  renderKeyFields();
  renderModels();
  const n = providersWithKeys(state.keys).length;
  $('keyStatus').textContent = n ? `Saved. ${n} provider${n > 1 ? 's' : ''} ready.` : 'No keys saved.';
  if (n) setTimeout(() => toggleSettings(false), 900);
}

// ---------- blocked sites ----------

function renderBlockedSites() {
  $('blockedSites').value = state.blockedSites.join('\n');
}

function saveBlockedSites() {
  const lines = $('blockedSites').value.split(/\r?\n/);
  const sites = [...new Set(lines.map(normalizeSite).filter(Boolean))];
  const rejected = lines.filter((l) => l.trim() && !normalizeSite(l));
  state.blockedSites = sites;
  persist({ blockedSites: sites });
  renderBlockedSites();
  $('blockedStatus').textContent = rejected.length
    ? `Saved ${sites.length} sites. Ignored: ${rejected.map((l) => l.trim()).join(', ')}.`
    : `Saved ${sites.length} site${sites.length === 1 ? '' : 's'}.`;
}

const BLOCKED_MESSAGE = 'This site is on your blocked list, so nothing was read. Manage the list in Settings.';

// ---------- site access ----------

async function refreshSiteAccess() {
  $('siteAccess').hidden = !(await chrome.permissions.contains({ origins: SITE_ORIGINS }));
}

async function revokeSiteAccess() {
  await chrome.permissions.remove({ origins: SITE_ORIGINS });
  await refreshSiteAccess();
}

function fillSelect(select, options, selected) {
  for (const [value, label] of options) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    o.selected = value === selected;
    select.append(o);
  }
}

// ---------- personas ----------

function allPersonas() {
  return [...BUILT_IN_PERSONAS, ...state.custom.map(customPersona)];
}

function findPersona(id) {
  return allPersonas().find((p) => p.id === id);
}

function renderPersonas() {
  const wrap = $('personas');
  wrap.replaceChildren();
  for (const p of allPersonas()) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.dataset.selected = String(p.id === state.personaId);

    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'pick';
    pick.textContent = p.name;
    pick.title = p.audience;
    pick.setAttribute('role', 'radio');
    pick.setAttribute('aria-checked', String(p.id === state.personaId));
    pick.addEventListener('click', () => {
      state.personaId = p.id;
      persist({ personaId: p.id });
      renderPersonas();
    });
    chip.append(pick);

    if (p.custom) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remove ${p.name}`);
      remove.addEventListener('click', () => {
        state.custom = state.custom.filter((d) => customPersona(d).id !== p.id);
        if (state.personaId === p.id) state.personaId = 'professional';
        persist({ custom: state.custom, personaId: state.personaId });
        renderPersonas();
      });
      chip.append(remove);
    }
    wrap.append(chip);
  }
}

function addCustomPersona(e) {
  e.preventDefault();
  const text = $('customInput').value.trim();
  if (text.length < 2) return;
  const p = customPersona(text);
  if (!findPersona(p.id)) state.custom.push(text);
  state.personaId = p.id;
  persist({ custom: state.custom, personaId: p.id });
  $('customInput').value = '';
  renderPersonas();
}

// ---------- page extraction ----------

class AccessError extends Error {}
class UnsupportedPageError extends Error {}
class PdfError extends Error {}

async function activeTab(tabId) {
  const tab = tabId != null ? await chrome.tabs.get(tabId).catch(() => null) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab || tab.id == null) throw new UnsupportedPageError();
  if (tab.url && !/^https?:/i.test(tab.url)) throw new UnsupportedPageError();
  return tab;
}

async function extractPage(tab) {
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['vendor/Readability.js', 'content/extract.js'],
    });
  } catch (err) {
    const msg = String((err && err.message) || err);
    // Without access we cannot even see the tab's URL, so a missing URL also means "ask".
    if (!tab.url || /cannot access contents|permission/i.test(msg)) throw new AccessError(msg);
    throw new UnsupportedPageError(msg);
  }
  const page = results && results[0] && results[0].result;
  if (!page) throw new UnsupportedPageError();
  return { ...page, tabId: tab.id };
}

// ---------- PDFs ----------

let pdfjsPromise = null;
function loadPdfjs() {
  // Loaded on first use, so ordinary pages do not pay for pdf.js.
  pdfjsPromise ||= import('../vendor/pdfjs/pdf.min.mjs').then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');
    return lib;
  });
  return pdfjsPromise;
}

/** Runs inside the PDF tab: fetch the PDF's own URL (same origin) and return it as base64. */
function readPdfInTab(maxBytes) {
  return fetch(location.href).then(async (res) => {
    if (!res.ok) return { error: `Could not download this PDF (HTTP ${res.status}).` };
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      return { error: `This PDF is ${(buf.byteLength / 1048576).toFixed(1)} MB; the limit is 20 MB.` };
    }
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { base64: btoa(bin), bytes: buf.byteLength };
  });
}

/**
 * Turn a PDF tab into a page object: its text extracted with pdf.js, or the file itself when
 * there is no text layer. Also returns the wording for the status line.
 */
async function readPdf(tab) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.tabId }, func: readPdfInTab, args: [PDF_LIMITS.maxBytes] });
  const got = res && res.result;
  if (!got) throw new PdfError('Could not read this PDF.');
  if (got.error) throw new PdfError(got.error);

  let pdf;
  try {
    pdf = await extractPdfText(await loadPdfjs(), base64ToBytes(got.base64));
  } catch (err) {
    if (err && err.name === 'PasswordException') throw new PdfError('This PDF is password-protected.');
    throw new PdfError('This PDF could not be parsed.');
  }
  const title = pdf.title || tab.title || fileNameFromUrl(tab.url);
  const plural = (n) => `${n} page${n === 1 ? '' : 's'}`;
  if (pdf.text.length >= MIN_PAGE_CHARS) {
    const pages = pdf.pagesRead < pdf.numPages ? `${pdf.pagesRead} of ${plural(pdf.numPages)}` : plural(pdf.numPages);
    const words = pdf.text.trim().split(/\s+/).length.toLocaleString();
    return { page: { title, url: tab.url, text: pdf.text }, what: `the PDF's text (${pages}, about ${words} words)` };
  }
  const tooBig = checkPdfLimits({ bytes: got.bytes, numPages: pdf.numPages });
  if (tooBig) throw new PdfError(tooBig);
  const mb = (got.bytes / 1048576).toFixed(1);
  return {
    page: { title, url: tab.url, text: '', attachment: { type: 'pdf', data: got.base64, filename: fileNameFromUrl(tab.url), pages: pdf.numPages } },
    what: `the PDF file itself (${plural(pdf.numPages)}, ${mb} MB; it has no selectable text)`,
  };
}

async function grantAccess() {
  // Must run directly from the click so Chrome shows its permission prompt.
  const granted = await chrome.permissions.request({ origins: SITE_ORIGINS });
  if (granted) {
    $('access').hidden = true;
    refreshSiteAccess();
    run();
  } else {
    setStatus('Access was not granted. You can still click the toolbar icon on a tab for one-time access.', true);
  }
}

// ---------- main flow ----------

async function run({ tabId } = {}) {
  if (state.controller) return;
  if (!state.model) {
    toggleSettings(true);
    setStatus('Add an API key for Claude, OpenAI or Gemini to get started.', true);
    $('key-anthropic').focus();
    return;
  }

  const persona = findPersona(state.personaId) || BUILT_IN_PERSONAS[2];
  const model = state.model;
  $('access').hidden = true;
  $('rawWrap').hidden = true;
  $('exports').hidden = true;
  $('askForm').hidden = true;
  $('thread').hidden = true;
  $('meta').textContent = '';
  setBusy(true);
  setStatus('Reading the page…');

  try {
    const tab = await activeTab(tabId);
    // Without host permission the URL is unknown here; it is checked again after extraction.
    if (isBlocked(tab.url, state.blockedSites)) {
      setStatus(BLOCKED_MESSAGE, true);
      return;
    }
    const extracted = await extractPage(tab);
    if (isBlocked(extracted.url, state.blockedSites)) {
      setStatus(BLOCKED_MESSAGE, true);
      return;
    }
    let page;
    let what;
    if (extracted.contentType === 'application/pdf') {
      setStatus('Reading the PDF…');
      ({ page, what } = await readPdf(extracted));
    } else {
      const usingSelection = extracted.selection.length >= MIN_SELECTION_CHARS;
      const text = usingSelection ? extracted.selection : extracted.text;
      if (text.length < MIN_PAGE_CHARS) {
        setStatus('There is not enough readable text on this page to summarize.', true);
        return;
      }
      const { truncated } = truncatePage(text);
      const words = text.trim().split(/\s+/).length.toLocaleString();
      const source = usingSelection ? 'your selected text' : truncated ? 'the first part of the page' : 'the page text';
      what = `${source} (about ${words} words)`;
      page = { title: extracted.title, url: extracted.url, text };
    }
    // Say exactly what is leaving the browser and where it is going.
    let host = 'this page';
    try {
      host = new URL(page.url).hostname || host;
    } catch {
      /* keep the generic wording */
    }
    setStatus(`Sending ${what} from ${host} to ${PROVIDERS[getModel(model).provider].name} for ${persona.name}…`);

    state.controller = new AbortController();
    render({}, true);

    const out = await summarize({
      apiKey: state.keys[getModel(model).provider],
      model,
      persona,
      length: state.length,
      language: state.language,
      page,
      signal: state.controller.signal,
      onPartial: (partial) => render(partial, true),
      onRetry: () => setStatus('The reply did not match the expected format. Asking once more…'),
    });

    if (out.ok) {
      const thread = [];
      state.last = {
        summary: out.summary,
        meta: { persona: persona.name, url: page.url, model: getModel(model).name, language: state.language, thread },
        page,
        model,
        thread,
        tabId: extracted.tabId,
        isPdf: extracted.contentType === 'application/pdf',
      };
      render(out.summary, false);
      renderThread();
      recordHistory();
      $('exports').hidden = false;
      $('askForm').hidden = false;
      $('askInput').value = '';
      setStatus(out.attempts.length > 1 ? 'Done (needed one retry).' : 'Done.');
    } else {
      $('result').hidden = true;
      $('raw').textContent =
        `Validation errors:\n- ${out.errors.join('\n- ')}\n\nLast reply:\n${out.attempts.at(-1).raw}`;
      $('rawWrap').hidden = false;
      setStatus('The model did not return a usable summary after one retry. Try again or switch model.', true);
    }
    $('meta').textContent = metaLine(model, out);
  } catch (err) {
    $('result').classList.remove('streaming');
    if (err instanceof AccessError) {
      $('result').hidden = true;
      $('access').hidden = false;
      setStatus('');
    } else if (err instanceof UnsupportedPageError) {
      $('result').hidden = true;
      setStatus('This page cannot be read. Browser pages and the Chrome Web Store are not supported.', true);
    } else if (err instanceof PdfError) {
      $('result').hidden = true;
      setStatus(err.message, true);
    } else {
      if (!state.last) $('result').hidden = true;
      setStatus(friendlyError(err), !(err && err.name === 'AbortError'));
      if (/rejected the API key/.test(friendlyError(err))) toggleSettings(true);
    }
  } finally {
    state.controller = null;
    setBusy(false);
  }
}

function setBusy(busy) {
  $('go').disabled = busy;
  $('askGo').disabled = busy;
  $('stop').hidden = !busy;
}

// ---------- follow-up questions ----------

async function ask(question) {
  if (state.controller || !state.last) return;
  if (!state.last.page) {
    setStatus('Open the page and summarize it again to ask questions about it.', true);
    return;
  }
  const { page, summary, thread, model } = state.last;
  const turn = { question, answer: '' };
  thread.push(turn);
  renderThread(turn);
  setBusy(true);
  setStatus(`Asking ${PROVIDERS[getModel(model).provider].name}…`);
  state.controller = new AbortController();
  try {
    const out = await answerQuestion({
      apiKey: state.keys[getModel(model).provider],
      model,
      page,
      summary,
      thread: thread.slice(0, -1),
      question,
      language: state.language,
      signal: state.controller.signal,
      onPartial: (partial) => {
        turn.answer = str(partial.answer);
        renderThread(turn);
      },
      onRetry: () => setStatus('The reply did not match the expected format. Asking once more…'),
    });
    if (out.ok) {
      turn.answer = out.value.answer;
      renderThread();
      recordHistory();
      setStatus(`Answered${out.attempts.length > 1 ? ' (needed one retry)' : ''}.`);
      $('meta').textContent = metaLine(model, out);
      $('askInput').value = '';
    } else {
      thread.pop();
      renderThread();
      setStatus('The model did not return a usable answer after one retry. Try again or switch model.', true);
    }
  } catch (err) {
    thread.pop();
    renderThread();
    setStatus(friendlyError(err), !(err && err.name === 'AbortError'));
  } finally {
    state.controller = null;
    setBusy(false);
  }
}

/** Render the question/answer thread; `streamingTurn` is the one still being answered. */
function renderThread(streamingTurn = null) {
  const wrap = $('thread');
  const thread = (state.last && state.last.thread) || [];
  wrap.hidden = thread.length === 0;
  wrap.replaceChildren(
    ...thread.map((t) => {
      const turn = document.createElement('div');
      turn.className = 'turn' + (t === streamingTurn ? ' streaming' : '');
      const q = document.createElement('p');
      q.className = 'q';
      q.textContent = t.question;
      const a = document.createElement('p');
      a.className = 'a';
      a.textContent = t.answer;
      turn.append(q, a);
      return turn;
    }),
  );
}

function setStatus(text, isError = false) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function metaLine(model, out) {
  const m = getModel(model);
  const secs = (out.latencyMs / 1000).toFixed(1);
  const cost = out.costUsd < 0.01 ? `$${out.costUsd.toFixed(5)}` : `$${out.costUsd.toFixed(3)}`;
  const tokens = `${out.usage.input_tokens.toLocaleString()} in / ${out.usage.output_tokens.toLocaleString()} out tokens`;
  return [m ? m.name : model, `${secs} s`, tokens, cost].join(' · ');
}

// ---------- rendering (tolerates partial objects while streaming) ----------

function render(s, streaming) {
  const result = $('result');
  result.hidden = false;
  result.classList.toggle('streaming', streaming);

  $('rTitle').textContent = str(s.title);
  $('rTldr').textContent = str(s.tldr);

  const points = arr(s.key_points)
    .map((p) => ({ point: pointText(p), quote: quoteText(p) }))
    .filter((p) => p.point);
  $('rPointsWrap').hidden = points.length === 0;
  if (streaming) fillList($('rPoints'), points.map((p) => p.point));
  else fillPoints($('rPoints'), points);

  const glossary = arr(s.glossary).filter((g) => g && str(g.term));
  $('rGlossaryWrap').hidden = glossary.length === 0;
  const dl = $('rGlossary');
  dl.replaceChildren();
  for (const g of glossary) {
    const dt = document.createElement('dt');
    dt.textContent = str(g.term);
    const dd = document.createElement('dd');
    dd.textContent = str(g.definition);
    dl.append(dt, dd);
  }

  const questions = arr(s.questions).map(str).filter(Boolean);
  $('rQuestionsWrap').hidden = questions.length === 0;
  if (streaming) fillList($('rQuestions'), questions);
  else fillButtons($('rQuestions'), questions, ask);
}

/** Key points with a "source" toggle that shows the quote and highlights it on the page. */
function fillPoints(ul, points) {
  ul.replaceChildren(
    ...points.map(({ point, quote }) => {
      const li = document.createElement('li');
      li.className = 'point';
      const text = document.createElement('span');
      text.textContent = point;
      li.append(text);
      if (quote) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'source';
        button.textContent = 'source';
        button.setAttribute('aria-expanded', 'false');
        button.title = 'Show the passage this point came from';
        const block = document.createElement('blockquote');
        block.className = 'quote';
        block.textContent = `“${quote}”`;
        block.hidden = true;
        button.addEventListener('click', () => {
          const open = block.hidden;
          block.hidden = !open;
          button.setAttribute('aria-expanded', String(open));
          if (open) showSourceOnPage(quote);
        });
        li.append(button, block);
      }
      return li;
    }),
  );
}

/** Scroll the summarized tab to the quote and highlight it, when that tab still shows the page. */
async function showSourceOnPage(quote) {
  const last = state.last;
  if (!last || last.tabId == null || last.isPdf || !last.page) return;
  let tab;
  try {
    tab = await chrome.tabs.get(last.tabId);
  } catch {
    return; // the tab was closed; the quote is still shown in the panel
  }
  if (!tab.url || tab.url.split('#')[0] !== String(last.page.url).split('#')[0]) {
    setStatus('The tab has moved to another page; the quote is shown here instead.');
    return;
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (q) => { window.__personaSummarizerQuote = q; }, args: [quote] });
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/find-passage.js', 'content/highlight.js'] });
    const out = res && res.result;
    setStatus(out && out.found ? (out.mode === 'exact' ? 'Passage highlighted on the page.' : 'Highlighted the start of the passage on the page.') : 'That passage was not found on the page; the quote is shown here instead.');
  } catch {
    setStatus('Could not reach the page to highlight the passage; the quote is shown here instead.');
  }
}

function fillButtons(ul, items, onClick) {
  ul.replaceChildren(
    ...items.map((t) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ask';
      b.textContent = t;
      b.title = 'Ask this question about the page';
      b.addEventListener('click', () => onClick(t));
      li.append(b);
      return li;
    }),
  );
}

const str = (v) => (typeof v === 'string' ? v : '');
const arr = (v) => (Array.isArray(v) ? v : []);

function fillList(ul, items) {
  ul.replaceChildren(
    ...items.map((t) => {
      const li = document.createElement('li');
      li.textContent = t;
      return li;
    }),
  );
}

// ---------- export ----------

function flash(button, text) {
  const original = button.dataset.label || button.textContent;
  button.dataset.label = original;
  button.textContent = text;
  setTimeout(() => (button.textContent = original), 1400);
}

async function copyRich() {
  if (!state.last) return;
  const { summary, meta } = state.last;
  const plain = toPlainText(summary, meta);
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([toHtml(summary, meta)], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      }),
    ]);
  } catch {
    await navigator.clipboard.writeText(plain);
  }
  flash($('copy'), 'Copied');
}

async function copyMarkdown() {
  if (!state.last) return;
  await navigator.clipboard.writeText(toMarkdown(state.last.summary, state.last.meta));
  flash($('copyMd'), 'Copied');
}

async function emailSummary() {
  if (!state.last) return;
  const { summary, meta } = state.last;
  // Also put the full text on the clipboard, since mailto bodies have a length limit.
  try {
    await navigator.clipboard.writeText(toPlainText(summary, meta));
  } catch {
    /* clipboard is a convenience here */
  }
  const a = document.createElement('a');
  a.href = toMailto(summary, meta);
  a.target = '_blank';
  a.rel = 'noopener';
  a.click();
}

async function openPrintView() {
  if (!state.last) return;
  await chrome.storage.session.set({ printJob: state.last });
  await chrome.tabs.create({ url: chrome.runtime.getURL('export/print.html') });
}

function downloadMarkdown() {
  if (!state.last) return;
  const { summary, meta } = state.last;
  const url = URL.createObjectURL(new Blob([toMarkdown(summary, meta)], { type: 'text/markdown' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeFilename(summary.title)}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
