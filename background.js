// Service worker. The side panel does the real work; this only wires up the toolbar
// button and keeps stored settings (including API keys) out of reach of content scripts.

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
}
