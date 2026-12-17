// Service worker. The side panel does the real work; this wires up the toolbar button, the
// keyboard shortcut (via _execute_action), the "Summarize for…" context menu, and keeps
// stored settings (including API keys) out of reach of content scripts.
import { BUILT_IN_PERSONAS, customPersona } from './core/personas.js';

// Runs every time the worker starts, not only on install or browser start-up, so the
// storage restriction is in place after an enable, reload or update as well.
configure();
chrome.runtime.onInstalled.addListener(configure);
chrome.runtime.onStartup.addListener(configure);

function configure() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
  // By default content scripts can read storage.local. Only extension pages should.
  chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(console.error);
  chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(console.error);
  buildMenus().catch(console.error);
}

// ---------- context menu ----------

const MENU_ROOT = 'summarize-for';
const MENU_PREFIX = 'persona:';
const CONTEXTS = ['page', 'selection'];

async function buildMenus() {
  const { custom } = await chrome.storage.local.get('custom');
  const personas = [...BUILT_IN_PERSONAS, ...(Array.isArray(custom) ? custom.map(customPersona) : [])];
  await chrome.contextMenus.removeAll();
  const create = (item) =>
    new Promise((resolve) => chrome.contextMenus.create(item, () => resolve(chrome.runtime.lastError)));
  await create({ id: MENU_ROOT, title: 'Summarize for…', contexts: CONTEXTS });
  for (const p of personas) {
    await create({ id: MENU_PREFIX + p.id, parentId: MENU_ROOT, title: p.name, contexts: CONTEXTS });
  }
}

// Custom readers added or removed in the panel appear in the menu too.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.custom) buildMenus().catch(console.error);
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const id = String(info.menuItemId);
  if (!tab || tab.id == null || !id.startsWith(MENU_PREFIX)) return;
  // Opening the panel must happen directly in the gesture; the panel then picks up the request.
  await chrome.sidePanel.open({ tabId: tab.id });
  await chrome.storage.session.set({ pendingRun: { tabId: tab.id, personaId: id.slice(MENU_PREFIX.length), at: Date.now() } });
});
