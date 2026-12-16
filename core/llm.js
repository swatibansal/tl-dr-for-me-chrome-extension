// Provider-neutral streaming client. No SDKs, so it runs unchanged in an
// extension page and in Node 18+. Provider specifics live in providers.js.

import { ADAPTERS } from './providers.js';
import { getModel, PROVIDERS } from './models.js';

export class ApiError extends Error {
  constructor(message, { status = 0, type = 'api_error', provider = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.type = type;
    this.provider = provider;
  }
}

/** A message a non-engineer can act on. */
export function friendlyError(err) {
  if (err && err.name === 'AbortError') return 'Stopped.';
  const who = (err && err.provider && PROVIDERS[err.provider] && PROVIDERS[err.provider].name) || 'The provider';
  const status = err && err.status;
  const msg = String((err && err.message) || '');
  // Gemini reports a bad key as HTTP 400, so check the wording as well as the status.
  if (status === 401 || /api key not valid|invalid api key|incorrect api key|invalid x-api-key/i.test(msg)) {
    return `${who} rejected the API key. Check it in Settings.`;
  }
  if (status === 403) return `${who} says this API key is not allowed to use that model.`;
  if (status === 404) return `${who} could not find that model for this API key.`;
  if (status === 413) return 'The page is too large to send.';
  if (status === 429) return `${who} rate limit or quota reached. Wait a moment, or check your billing, then try again.`;
  if (status === 529 || (err && err.type === 'overloaded_error')) return `${who} is overloaded right now. Try again shortly.`;
  if (status >= 500) return `${who} had a server error. Try again shortly.`;
  if (err instanceof TypeError) return `Could not reach ${who}. Check your connection.`;
  return msg || 'Something went wrong.';
}

/**
 * Send one request and stream the reply.
 * The provider is taken from the model registry unless `provider` is given.
 * onText(delta, fullTextSoFar) fires for each chunk of text as it arrives.
 * Resolves to { text, usage: { input_tokens, output_tokens }, stopReason, ttftMs, latencyMs }.
 */
export async function streamMessage({
  apiKey,
  model,
  provider,
  system,
  messages,
  maxTokens = 8192, // leaves room for models that spend output tokens on reasoning first
  signal,
  onText,
  fetchImpl = globalThis.fetch,
}) {
  const providerId = provider || (getModel(model) && getModel(model).provider) || 'anthropic';
  const adapter = ADAPTERS[providerId];
  if (!adapter) throw new ApiError(`Unknown provider: ${providerId}`);
  if (!apiKey) {
    throw new ApiError(`No ${PROVIDERS[providerId].keyLabel} set. Add one in Settings.`, { status: 401, provider: providerId });
  }

  const t0 = performance.now();
  const req = adapter.request({ apiKey, model, system, messages, maxTokens });
  const res = await fetchImpl(req.url, {
    method: 'POST',
    signal,
    headers: req.headers,
    body: JSON.stringify(req.body),
  });

  if (!res.ok) {
    let info = null;
    try {
      info = adapter.error(await res.json());
    } catch {
      /* body was not JSON; fall through to the generic message */
    }
    throw new ApiError((info && info.message) || `Request failed with HTTP ${res.status}`, {
      status: res.status,
      type: (info && info.type) || 'api_error',
      provider: providerId,
    });
  }

  const acc = {
    text: '',
    stopReason: null,
    ttftMs: null,
    usage: { input_tokens: 0, output_tokens: 0 },
    emit(delta) {
      if (acc.ttftMs === null) acc.ttftMs = performance.now() - t0;
      acc.text += delta;
      if (onText) onText(delta, acc.text);
    },
    fail(message, opts = {}) {
      throw new ApiError(message, { ...opts, provider: providerId });
    },
  };

  for await (const data of sseData(res.body)) {
    if (data === '[DONE]') continue; // OpenAI's end-of-stream marker
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      continue; // ignore a malformed keep-alive line
    }
    adapter.onEvent(event, acc);
  }

  return {
    text: acc.text,
    usage: acc.usage,
    stopReason: acc.stopReason,
    ttftMs: acc.ttftMs,
    latencyMs: performance.now() - t0,
  };
}

/** Yield the `data:` payload of each server-sent event from a byte stream. */
export async function* sseData(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  const reader = body.getReader();
  const payload = (block) =>
    block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trimStart())
      .join('\n');
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep).replace(/^\r?\n\r?\n/, '');
        const data = payload(block);
        if (data) yield data;
      }
    }
    // A stream may end without a trailing blank line.
    const last = payload(buffer + decoder.decode());
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}
