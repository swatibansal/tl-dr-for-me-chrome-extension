import { streamMessage } from './llm.js';
import { buildSystemPrompt, buildUserContent, buildRetryMessage } from './prompt.js';
import { parseAndValidate, SUMMARY_SCHEMA } from './schema.js';
import { parsePartialJson } from './partial-json.js';
import { costUsd } from './models.js';

const MAX_ATTEMPTS = 2; // the first try plus exactly one retry

/**
 * Summarize a page for a persona.
 *
 * Every reply is validated against the schema. If validation fails, the model is
 * asked once more, with its own reply and the validation errors in the conversation.
 *
 * Callbacks:
 *   onPartial(partialObject, attemptNumber)  live, best-effort view of the streaming JSON
 *   onRetry(errors)                          fired when the first reply failed validation
 *
 * Resolves to:
 *   { ok, summary, errors, attempts: [{ raw, valid, errors, usage, latencyMs, ttftMs, stopReason }],
 *     firstAttemptValid, usage, costUsd, latencyMs, ttftMs }
 * Throws ApiError (or AbortError) for transport-level failures.
 */
/**
 * Send a request whose reply must be a JSON object matching `schema`. If validation fails the
 * model is asked once more, with its own reply and the validation errors in the conversation.
 *
 * Callbacks: onPartial(partialObject, attemptNumber), onRetry(errors).
 * Resolves to { ok, value, errors, attempts, firstAttemptValid, usage, costUsd, latencyMs, ttftMs }.
 * Throws ApiError (or AbortError) for transport-level failures.
 */
export async function requestJson({ apiKey, model, system, messages, schema = SUMMARY_SCHEMA, maxTokens, signal, onPartial, onRetry, fetchImpl }) {
  const turns = [...messages];
  const attempts = [];
  let result = null;

  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    const reply = await streamMessage({
      apiKey,
      model,
      system,
      messages: turns,
      maxTokens,
      signal,
      fetchImpl,
      onText: onPartial
        ? (_delta, full) => {
            const partial = parsePartialJson(full);
            if (partial) onPartial(partial, n);
          }
        : undefined,
    });

    result = parseAndValidate(reply.text, schema);
    if (!result.ok && reply.stopReason === 'max_tokens') {
      result.errors.unshift('reply was cut off before the JSON was complete; be more concise');
    }
    attempts.push({
      raw: reply.text,
      valid: result.ok,
      errors: result.errors,
      usage: reply.usage,
      latencyMs: reply.latencyMs,
      ttftMs: reply.ttftMs,
      stopReason: reply.stopReason,
    });

    if (result.ok || n === MAX_ATTEMPTS) break;

    if (onRetry) onRetry(result.errors);
    turns.push(
      { role: 'assistant', content: reply.text || '(empty reply)' },
      { role: 'user', content: buildRetryMessage(result.errors) },
    );
  }

  const usage = attempts.reduce(
    (acc, a) => ({
      input_tokens: acc.input_tokens + a.usage.input_tokens,
      output_tokens: acc.output_tokens + a.usage.output_tokens,
    }),
    { input_tokens: 0, output_tokens: 0 },
  );

  return {
    ok: result.ok,
    value: result.ok ? result.value : null,
    errors: result.ok ? [] : result.errors,
    attempts,
    firstAttemptValid: attempts[0].valid,
    usage,
    // Cost is summed per request because pricing tiers apply per request.
    costUsd: attempts.reduce((sum, a) => sum + costUsd(model, a.usage), 0),
    latencyMs: attempts.reduce((sum, a) => sum + a.latencyMs, 0),
    ttftMs: attempts[0].ttftMs,
  };
}

/**
 * Summarize a page for a persona. See requestJson for the validation and retry behaviour.
 * Resolves to the requestJson result plus `summary` (the validated object, or null).
 */
export async function summarize({ apiKey, model, persona, length = 'medium', language = 'auto', page, signal, onPartial, onRetry, fetchImpl }) {
  const out = await requestJson({
    apiKey,
    model,
    system: buildSystemPrompt(),
    // A string for web pages; [pdfPart, textPart] when the page is an attached PDF.
    messages: [{ role: 'user', content: buildUserContent({ persona, length, page, language }) }],
    schema: SUMMARY_SCHEMA,
    signal,
    onPartial,
    onRetry,
    fetchImpl,
  });
  return { ...out, summary: out.value };
}
