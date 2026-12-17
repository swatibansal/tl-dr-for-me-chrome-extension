// Lists the Gemini models the configured key can call, with the methods each supports.
// Keys are read from the environment or the project's .env file; nothing secret is printed.
//   node eval/list-models.js
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
if (!key) {
  console.error('No GEMINI_API_KEY in the environment or .env');
  process.exit(1);
}
const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', { headers: { 'x-goog-api-key': key } });
if (!res.ok) {
  console.error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  process.exit(1);
}
const { models = [] } = await res.json();
const rows = models
  .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
  .map((m) => `${m.name.replace('models/', '').padEnd(40)} in ${String(m.inputTokenLimit).padStart(8)}  out ${String(m.outputTokenLimit).padStart(7)}  ${m.displayName}`)
  .sort();
console.log(rows.join('\n'));
