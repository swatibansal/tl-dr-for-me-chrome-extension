// Provider and model registry. The first model listed for a provider is its default.
//
// Prices are USD per million tokens at standard (non-batch) rates, checked 2026-12-17:
//   Anthropic  https://platform.claude.com/docs/en/about-claude/pricing
//   OpenAI     https://developers.openai.com/api/docs/pricing
//   Google     https://ai.google.dev/gemini-api/docs/pricing
// Update here if pricing changes; the cost shown in the panel and the benchmark both read this.
//
// Higher long-prompt rates (Haiku over 100K tokens) are modelled. OpenAI's and Gemini's
// long-context tiers start above 200K tokens, far beyond what this extension sends.

export const PROVIDERS = {
  anthropic: {
    name: 'Anthropic',
    keyLabel: 'Claude API key',
    keyPlaceholder: 'sk-ant-…',
    keyHelp: 'platform.claude.com/settings/keys',
    envVars: ['ANTHROPIC_API_KEY'],
  },
  openai: {
    name: 'OpenAI',
    keyLabel: 'OpenAI API key',
    keyPlaceholder: 'sk-…',
    keyHelp: 'platform.openai.com/api-keys',
    envVars: ['OPENAI_API_KEY'],
  },
  google: {
    name: 'Google',
    keyLabel: 'Gemini API key',
    keyPlaceholder: 'AIza…',
    keyHelp: 'aistudio.google.com/apikey',
    envVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  },
};

export const MODELS = [
  // ---- Anthropic ----
  {
    id: 'claude-haiku-5-5',
    provider: 'anthropic',
    name: 'Claude Haiku 5.5',
    label: 'Claude Haiku 5.5 · fastest',
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    longPrompt: { thresholdTokens: 100_000, inputPerMTok: 0.5, outputPerMTok: 2.5 },
  },
  {
    id: 'claude-sonnet-5-5',
    provider: 'anthropic',
    name: 'Claude Sonnet 5.5',
    label: 'Claude Sonnet 5.5 · balanced',
    inputPerMTok: 2,
    outputPerMTok: 10,
  },
  {
    id: 'claude-opus-5-5',
    provider: 'anthropic',
    name: 'Claude Opus 5.5',
    label: 'Claude Opus 5.5 · strongest',
    inputPerMTok: 4,
    outputPerMTok: 20,
  },

  // ---- OpenAI ----
  {
    id: 'gpt-6-luna',
    provider: 'openai',
    name: 'GPT-6 Luna',
    label: 'GPT-6 Luna · fastest',
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
  },
  {
    id: 'gpt-6.1-terra',
    provider: 'openai',
    name: 'GPT-6.1 Terra',
    label: 'GPT-6.1 Terra · balanced',
    inputPerMTok: 1,
    outputPerMTok: 5,
  },
  {
    id: 'gpt-6.2-sol',
    provider: 'openai',
    name: 'GPT-6.2 Sol',
    label: 'GPT-6.2 Sol · strongest',
    inputPerMTok: 2,
    outputPerMTok: 10,
  },

  // ---- Google ----
  {
    id: 'gemini-3.5-flash-lite',
    provider: 'google',
    name: 'Gemini 3.5 Flash-Lite',
    label: 'Gemini 3.5 Flash-Lite · fastest',
    inputPerMTok: 0.3,
    outputPerMTok: 2.5,
  },
  {
    id: 'gemini-3.8-flash',
    provider: 'google',
    name: 'Gemini 3.8 Flash',
    label: 'Gemini 3.8 Flash · balanced',
    inputPerMTok: 0.75,
    outputPerMTok: 3.75,
    // Introductory pricing ends on this date.
    scheduled: { from: '2027-01-01', inputPerMTok: 1.5, outputPerMTok: 7.5 },
  },
  {
    // Gemini 4 Argon was retired for new users in December 2026; Carbon is its replacement.
    id: 'gemini-4-carbon',
    provider: 'google',
    name: 'Gemini 4 Carbon',
    label: 'Gemini 4 Carbon · strongest',
    inputPerMTok: 4,
    outputPerMTok: 20,
  },
];

export function getModel(id) {
  return MODELS.find((m) => m.id === id) || null;
}

export function modelsFor(provider) {
  return MODELS.filter((m) => m.provider === provider);
}

/** Provider ids that have a non-empty key in `keys` ({ anthropic, openai, google }). */
export function providersWithKeys(keys = {}) {
  return Object.keys(PROVIDERS).filter((p) => typeof keys[p] === 'string' && keys[p].trim());
}

/** Models the user can actually run, in registry order. */
export function availableModels(keys = {}) {
  const enabled = new Set(providersWithKeys(keys));
  return MODELS.filter((m) => enabled.has(m.provider));
}

/**
 * Which model to select: keep the preferred one if its provider has a key,
 * otherwise fall back to the default (first) model of the first provider with a key.
 */
export function pickModel(preferredId, keys = {}) {
  const available = availableModels(keys);
  if (available.some((m) => m.id === preferredId)) return preferredId;
  return available.length ? available[0].id : null;
}

/** Cost in USD for one request's usage ({ input_tokens, output_tokens }). */
export function costUsd(modelId, usage, now = new Date()) {
  const m = getModel(modelId);
  if (!m || !usage) return 0;
  const input = usage.input_tokens || 0;
  const output = usage.output_tokens || 0;
  let tier = m;
  if (m.scheduled && now >= new Date(m.scheduled.from + 'T00:00:00Z')) tier = m.scheduled;
  if (m.longPrompt && input > m.longPrompt.thresholdTokens) tier = m.longPrompt;
  return (input * tier.inputPerMTok + output * tier.outputPerMTok) / 1_000_000;
}
