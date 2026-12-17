// The JSON contract every model reply must satisfy, plus a small dependency-free
// validator (a subset of JSON Schema) so the same check runs in the extension and in Node.

export const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'tldr', 'key_points', 'glossary', 'questions'],
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 160 },
    tldr: { type: 'string', minLength: 1, maxLength: 600 },
    key_points: {
      type: 'array',
      minItems: 3,
      maxItems: 7,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['point', 'quote'],
        properties: {
          point: { type: 'string', minLength: 1, maxLength: 400 },
          // A short verbatim excerpt from the page that supports the point; "" when there is none.
          quote: { type: 'string', minLength: 0, maxLength: 300 },
        },
      },
    },
    glossary: {
      type: 'array',
      minItems: 0,
      maxItems: 6,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['term', 'definition'],
        properties: {
          term: { type: 'string', minLength: 1, maxLength: 80 },
          definition: { type: 'string', minLength: 1, maxLength: 300 },
        },
      },
    },
    questions: {
      type: 'array',
      minItems: 0,
      maxItems: 3,
      items: { type: 'string', minLength: 1, maxLength: 240 },
    },
  },
};

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number' && Number.isInteger(v)) return 'integer';
  return typeof v;
}

/**
 * Validate a value against a schema. Returns a list of human-readable error
 * strings ("$.key_points: expected at least 3 items, got 1"); empty means valid.
 */
export function validate(value, schema = SUMMARY_SCHEMA, path = '$', errors = []) {
  const actual = typeOf(value);
  const typeOk = schema.type === actual || (schema.type === 'number' && actual === 'integer');
  if (schema.type && !typeOk) {
    errors.push(`${path}: expected ${schema.type}, got ${actual}`);
    return errors;
  }

  if (schema.type === 'string') {
    const len = value.trim().length;
    if (schema.minLength != null && len < schema.minLength) {
      errors.push(`${path}: must not be empty`);
    }
    if (schema.maxLength != null && value.length > schema.maxLength) {
      errors.push(`${path}: must be at most ${schema.maxLength} characters, got ${value.length}`);
    }
  }

  if (schema.type === 'array') {
    if (schema.minItems != null && value.length < schema.minItems) {
      errors.push(`${path}: expected at least ${schema.minItems} items, got ${value.length}`);
    }
    if (schema.maxItems != null && value.length > schema.maxItems) {
      errors.push(`${path}: expected at most ${schema.maxItems} items, got ${value.length}`);
    }
    if (schema.items) {
      value.forEach((item, i) => validate(item, schema.items, `${path}[${i}]`, errors));
    }
  }

  if (schema.type === 'object') {
    for (const key of schema.required || []) {
      if (!(key in value)) errors.push(`${path}.${key}: required property is missing`);
    }
    for (const [key, v] of Object.entries(value)) {
      const sub = schema.properties && schema.properties[key];
      if (sub) validate(v, sub, `${path}.${key}`, errors);
      else if (schema.additionalProperties === false) {
        errors.push(`${path}.${key}: unexpected property`);
      }
    }
  }
  return errors;
}

/**
 * Pull a JSON object out of a model reply. Tolerates a ```json fence or stray
 * text around the object, since those are recoverable; anything else is an error.
 * Returns { value } or { error }.
 */
export function extractJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return { error: 'reply was empty' };
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return { error: 'reply did not contain a JSON object' };
  try {
    return { value: JSON.parse(raw.slice(start, end + 1)) };
  } catch (e) {
    return { error: `reply was not valid JSON (${e.message})` };
  }
}

/** Parse + validate in one step. Returns { ok, value, errors }. */
export function parseAndValidate(text, schema = SUMMARY_SCHEMA) {
  const parsed = extractJson(text);
  if (parsed.error) return { ok: false, value: null, errors: [parsed.error] };
  const errors = validate(parsed.value, schema);
  return { ok: errors.length === 0, value: parsed.value, errors };
}
