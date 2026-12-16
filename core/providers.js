// One adapter per provider. Each adapter knows three things:
//   request()  how to build the streaming HTTP request
//   onEvent()  how to read one server-sent event into the shared accumulator
//   error()    how to read an error body
// The neutral input is { system, messages: [{ role: 'user' | 'assistant', content }] }.
// Token usage is normalized to { input_tokens, output_tokens }, where output
// includes any reasoning/thinking tokens because every provider bills them as output.
//
// Message content is a string, or an array of parts for a PDF attachment:
//   { type: 'text', text } | { type: 'pdf', data (base64), filename }

const isParts = (content) => Array.isArray(content);
const parts = (content) => (isParts(content) ? content : [{ type: 'text', text: String(content) }]);

const anthropicPart = (p) =>
  p.type === 'pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: p.data } }
    : { type: 'text', text: p.text };

const openaiPart = (p) =>
  p.type === 'pdf'
    ? { type: 'file', file: { filename: p.filename || 'document.pdf', file_data: `data:application/pdf;base64,${p.data}` } }
    : { type: 'text', text: p.text };

const geminiPart = (p) => (p.type === 'pdf' ? { inline_data: { mime_type: 'application/pdf', data: p.data } } : { text: p.text });

/** String content is sent as-is; parts are mapped with the provider's block shape. */
const mapContent = (messages, toPart) =>
  messages.map((m) => ({ role: m.role, content: isParts(m.content) ? m.content.map(toPart) : m.content }));

export const ADAPTERS = {
  anthropic: {
    request({ apiKey, model, system, messages, maxTokens }) {
      return {
        url: 'https://api.anthropic.com/v1/messages',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          // Required for requests that carry a browser Origin header.
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: { model, max_tokens: maxTokens, system, messages: mapContent(messages, anthropicPart), stream: true },
      };
    },
    onEvent(event, acc) {
      switch (event.type) {
        case 'message_start': {
          const u = event.message && event.message.usage;
          if (u) {
            // Cache fields are counted as input so cost is never under-reported.
            acc.usage.input_tokens =
              (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
            acc.usage.output_tokens = u.output_tokens || 0;
          }
          break;
        }
        case 'content_block_delta':
          if (event.delta && event.delta.type === 'text_delta') acc.emit(event.delta.text);
          break;
        case 'message_delta':
          if (event.delta && event.delta.stop_reason) acc.stopReason = event.delta.stop_reason;
          if (event.usage && event.usage.output_tokens != null) acc.usage.output_tokens = event.usage.output_tokens;
          break;
        case 'error':
          acc.fail((event.error && event.error.message) || 'Stream error', {
            type: (event.error && event.error.type) || 'api_error',
            status: event.error && event.error.type === 'overloaded_error' ? 529 : 0,
          });
          break;
        default:
          break; // ping, block start/stop, thinking deltas
      }
    },
    error(body) {
      return body && body.error ? { message: body.error.message, type: body.error.type } : null;
    },
  },

  openai: {
    request({ apiKey, model, system, messages, maxTokens }) {
      return {
        url: 'https://api.openai.com/v1/chat/completions',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: {
          model,
          messages: [{ role: 'system', content: system }, ...mapContent(messages, openaiPart)],
          max_completion_tokens: maxTokens,
          stream: true,
          stream_options: { include_usage: true }, // adds a final chunk carrying token usage
        },
      };
    },
    onEvent(event, acc) {
      if (event.error) {
        acc.fail(event.error.message || 'Stream error', { type: event.error.type || 'api_error' });
        return;
      }
      // The final usage chunk has an empty choices array, so iterate rather than index.
      for (const choice of event.choices || []) {
        if (choice.delta && typeof choice.delta.content === 'string' && choice.delta.content) {
          acc.emit(choice.delta.content);
        }
        if (choice.finish_reason) {
          acc.stopReason = choice.finish_reason === 'length' ? 'max_tokens' : choice.finish_reason;
        }
      }
      if (event.usage) {
        acc.usage.input_tokens = event.usage.prompt_tokens || 0;
        acc.usage.output_tokens = event.usage.completion_tokens || 0; // includes reasoning tokens
      }
    },
    error(body) {
      return body && body.error ? { message: body.error.message, type: body.error.type || body.error.code } : null;
    },
  },

  google: {
    request({ apiKey, model, system, messages, maxTokens }) {
      return {
        url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: {
          system_instruction: { parts: [{ text: system }] },
          contents: messages.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: parts(m.content).map(geminiPart),
          })),
          generationConfig: { maxOutputTokens: maxTokens },
        },
      };
    },
    onEvent(event, acc) {
      if (event.error) {
        acc.fail(event.error.message || 'Stream error', { type: event.error.status || 'api_error', status: event.error.code || 0 });
        return;
      }
      if (event.promptFeedback && event.promptFeedback.blockReason) {
        acc.fail(`Gemini declined this page (${event.promptFeedback.blockReason}).`, { type: 'blocked' });
        return;
      }
      for (const candidate of event.candidates || []) {
        for (const part of (candidate.content && candidate.content.parts) || []) {
          // Parts flagged `thought` are reasoning summaries, not the answer.
          if (typeof part.text === 'string' && part.text && !part.thought) acc.emit(part.text);
        }
        if (candidate.finishReason) {
          acc.stopReason = candidate.finishReason === 'MAX_TOKENS' ? 'max_tokens' : candidate.finishReason.toLowerCase();
        }
      }
      const u = event.usageMetadata;
      if (u) {
        acc.usage.input_tokens = u.promptTokenCount || 0;
        acc.usage.output_tokens = (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0);
      }
    },
    error(body) {
      // Gemini sometimes wraps the error object in an array.
      const b = Array.isArray(body) ? body[0] : body;
      return b && b.error ? { message: b.error.message, type: b.error.status } : null;
    },
  },
};
