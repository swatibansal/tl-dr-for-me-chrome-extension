// Test helpers: a fake fetch that speaks the Messages API streaming protocol.

export const VALID = {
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

/** Build an SSE body for one reply and split it at awkward byte boundaries. */
export function sseResponse(text, { inputTokens = 100, outputTokens = 50, chunkSize = 37, stopReason = 'end_turn' } = {}) {
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: inputTokens, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'ping' },
  ];
  for (let i = 0; i < text.length; i += 9) {
    events.push({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 9) } });
  }
  events.push(
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: outputTokens } },
    { type: 'message_stop' },
  );
  const wire = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const bytes = new TextEncoder().encode(wire);
  const stream = new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += chunkSize) controller.enqueue(bytes.slice(i, i + chunkSize));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/**
 * Fake fetch. `replies` is a list of strings (or a function of the request body
 * returning a string); each call consumes the next one. Records request bodies.
 */
export function fakeFetch(replies) {
  const calls = [];
  const impl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ headers: init.headers, body });
    const next = typeof replies === 'function' ? replies(body, calls.length) : replies[calls.length - 1];
    if (next instanceof Response) return next;
    return sseResponse(next);
  };
  impl.calls = calls;
  return impl;
}
