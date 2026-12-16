import { PROVIDERS, getModel, modelsFor, providersWithKeys, pickModel } from '../core/models.js';
import { BUILT_IN_PERSONAS, LENGTHS, customPersona } from '../core/personas.js';
import { summarize } from '../core/summarize.js';
import { friendlyError } from '../core/llm.js';
import { truncatePage } from '../core/prompt.js';
import { toMarkdown, toPlainText, toHtml, toMailto, safeFilename } from '../core/export.js';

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
  personaId: 'professional',
  custom: [], // free-text descriptions of user-defined readers
  controller: null, // AbortController while a request is running
  last: null, // { summary, meta } of the most recent valid summary
};

init();

async function init() {
  const saved = await chrome.storage.local.get(['keys', 'apiKey', 'rememberKeys', 'model', 'length', 'personaId', 'custom']);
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
  state.custom = Array.isArray(saved.custom) ? saved.custom : [];
  state.personaId = saved.personaId || 'professional';
  if (!findPersona(state.personaId)) state.personaId = 'professional';

  renderKeyFields();
  renderModels();
  fillSelect($('length'), Object.entries(LENGTHS).map(([id, l]) => [id, l.label]), state.length);
  renderPersonas();

  if (!state.model) toggleSettings(true);

  $('settingsToggle').addEventListener('click', () => toggleSettings($('settings').hidden));
  $('keysForm').addEventListener('submit', saveKeys);
  $('remember').addEventListener('change', async (e) => {
    state.remember = e.target.checked;
    await persistKeys();
    renderRememberHint();
  });
  $('revoke').addEventListener('click', revokeSiteAccess);
  $('remember').checked = state.remember;
  renderRememberHint();
  refreshSiteAccess();
  $('model').addEventListener('change', (e) => {
    state.model = state.preferredModel = e.target.value;
    persist({ model: state.model });
  });
  $('length').addEventListener('change', (e) => persist({ length: (state.length = e.target.value) }));
  $('customForm').addEventListener('submit', addCustomPersona);
  $('go').addEventListener('click', run);
  $('stop').addEventListener('click', () => state.controller && state.controller.abort());
  $('grant').addEventListener('click', grantAccess);
  $('copy').addEventListener('click', copyRich);
  $('copyMd').addEventListener('click', copyMarkdown);
  $('email').addEventListener('click', emailSummary);
  $('pdf').addEventListener('click', openPrintView);
  $('download').addEventListener('click', downloadMarkdown);
}

// ---------- settings ----------

function persist(values) {
  return chrome.storage.local.set(values);
}

function toggleSettings(open) {
  $('settings').hidden = !open;
  $('settingsToggle').setAttribute('aria-expanded', String(open));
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
class UnsupportedPageError extends Error {
  constructor(message, kind = 'page') {
    super(message);
    this.kind = kind; // 'page' | 'pdf'
  }
}

async function extractPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.id == null) throw new UnsupportedPageError();
  if (tab.url && !/^https?:/i.test(tab.url)) throw new UnsupportedPageError();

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
  if (page.contentType === 'application/pdf') throw new UnsupportedPageError('PDF', 'pdf');
  return page;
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

async function run() {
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
  $('meta').textContent = '';
  setBusy(true);
  setStatus('Reading the page…');

  try {
    const page = await extractPage();
    const usingSelection = page.selection.length >= MIN_SELECTION_CHARS;
    const text = usingSelection ? page.selection : page.text;
    if (text.length < MIN_PAGE_CHARS) {
      setStatus('There is not enough readable text on this page to summarize.', true);
      return;
    }
    const { truncated } = truncatePage(text);
    // Say exactly what is leaving the browser and where it is going.
    const words = text.trim().split(/\s+/).length.toLocaleString();
    let host = 'this page';
    try {
      host = new URL(page.url).hostname || host;
    } catch {
      /* keep the generic wording */
    }
    const what = usingSelection ? 'your selected text' : truncated ? 'the first part of the page' : 'the page text';
    setStatus(`Sending ${what} (about ${words} words) from ${host} to ${PROVIDERS[getModel(model).provider].name} for ${persona.name}…`);

    state.controller = new AbortController();
    render({}, true);

    const out = await summarize({
      apiKey: state.keys[getModel(model).provider],
      model,
      persona,
      length: state.length,
      page: { title: page.title, url: page.url, text },
      signal: state.controller.signal,
      onPartial: (partial) => render(partial, true),
      onRetry: () => setStatus('The reply did not match the expected format. Asking once more…'),
    });

    if (out.ok) {
      state.last = {
        summary: out.summary,
        meta: { persona: persona.name, url: page.url, model: getModel(model).name },
      };
      render(out.summary, false);
      $('exports').hidden = false;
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
      setStatus(
        err.kind === 'pdf'
          ? 'This is a PDF, which is not supported yet. If the document has an HTML version, open that instead.'
          : 'This page cannot be read. Browser pages, the Chrome Web Store and PDFs are not supported.',
        true,
      );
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
  $('stop').hidden = !busy;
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

  const points = arr(s.key_points).map(str).filter(Boolean);
  $('rPointsWrap').hidden = points.length === 0;
  fillList($('rPoints'), points);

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
  fillList($('rQuestions'), questions);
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
