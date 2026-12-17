// Shared helpers for the browser-driven scripts (e2e suite and demo recording).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Copy the extension to a temp dir with all-sites host permission added. Automation cannot
 * click the toolbar icon, which is how the real extension gets access to a tab.
 */
export function stageExtension() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-ext-'));
  for (const entry of ['manifest.json', 'background.js', 'core', 'content', 'sidepanel', 'export', 'vendor', 'icons']) {
    fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
  }
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.host_permissions.push('http://*/*', 'https://*/*');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return dir;
}

export const VALID_SUMMARY = {
  title: 'Consumer lag explained',
  tldr: 'Lag shows whether consumers keep up with producers.',
  key_points: [
    { point: 'Lag is a gap between offsets.', quote: 'Consumer lag is the gap between the newest message' },
    { point: 'Watch the trend.', quote: '' },
    { point: 'Rebalances pause work.', quote: 'rebalance pauses consumption' },
  ],
  glossary: [{ term: 'Offset', definition: 'Position of a message in a partition.' }],
  questions: ['How do I alert on lag?'],
};

const chunks = (text, n = 9) => text.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g')) || [];

/** One streamed reply in a provider's server-sent-event wire format. */
export function sseBody(provider, text, { inputTokens = 900, outputTokens = 120 } = {}) {
  if (provider === 'anthropic') {
    const events = [
      { type: 'message_start', message: { usage: { input_tokens: inputTokens, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      ...chunks(text).map((t) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } })),
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: outputTokens } },
      { type: 'message_stop' },
    ];
    return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  }
  if (provider === 'openai') {
    const events = [
      ...chunks(text).map((t) => ({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] })),
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: inputTokens, completion_tokens: outputTokens } },
    ];
    return events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
  }
  const parts = chunks(text);
  return parts
    .map((t, i) => {
      const last = i === parts.length - 1;
      const event = {
        candidates: [{ content: { role: 'model', parts: [{ text: t }] }, index: 0, ...(last ? { finishReason: 'STOP' } : {}) }],
        ...(last ? { usageMetadata: { promptTokenCount: inputTokens, candidatesTokenCount: outputTokens } } : {}),
      };
      return `data: ${JSON.stringify(event)}\n\n`;
    })
    .join('');
}

/** True when a request body is a follow-up question rather than a summary (by its system prompt). */
export function isAnswerRequest(provider, body) {
  const system =
    provider === 'anthropic'
      ? body.system
      : provider === 'openai'
        ? (body.messages || []).find((m) => m.role === 'system')?.content
        : body.system_instruction?.parts?.[0]?.text;
  return /answer questions about one web page/i.test(String(system || ''));
}

export const API_URL_PATTERNS = {
  anthropic: 'https://api.anthropic.com/v1/messages',
  openai: 'https://api.openai.com/v1/chat/completions',
  google: 'https://generativelanguage.googleapis.com/**',
};

/**
 * The extension's own service worker (pages may register workers of their own), once Chromium
 * has installed its extension API bindings: right after start-up `chrome.tabs` and friends can
 * still be missing for a moment.
 */
export async function extensionWorker(ctx, { timeoutMs = 15_000 } = {}) {
  const ours = (w) => w.url().startsWith('chrome-extension://');
  let sw = ctx.serviceWorkers().find(ours);
  while (!sw) {
    const w = await ctx.waitForEvent('serviceworker');
    if (ours(w)) sw = w;
  }
  const start = Date.now();
  for (;;) {
    const ready = await sw.evaluate(() => typeof chrome === 'object' && !!(chrome.tabs && chrome.windows && chrome.scripting)).catch(() => false);
    if (ready) return sw;
    if (Date.now() - start > timeoutMs) throw new Error('extension service worker never exposed chrome.tabs/windows/scripting');
    await new Promise((r) => setTimeout(r, 100));
  }
}
