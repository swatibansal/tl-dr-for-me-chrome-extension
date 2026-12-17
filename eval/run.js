#!/usr/bin/env node
// Benchmark: runs the baseline task set through the same summarize() pipeline the
// extension uses (streaming, validation, one retry) and records, per model:
// success, valid-JSON rate, latency and cost. Writes eval/results.json and
// refreshes the results table in README.md.
//
// Keys come from the environment: ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY.
// By default every model whose provider has a key is run.
//
//   ANTHROPIC_API_KEY=sk-ant-... node eval/run.js
//   ANTHROPIC_API_KEY=... OPENAI_API_KEY=... GEMINI_API_KEY=... node eval/run.js
//   node eval/run.js --models claude-haiku-5-5,gpt-6-luna --runs 3

import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

import { summarize } from '../core/summarize.js';
import { PROVIDERS, getModel, availableModels } from '../core/models.js';
import { BUILT_IN_PERSONAS, LENGTHS, customPersona } from '../core/personas.js';
import { TASKS } from './tasks.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
export const START = '<!-- BENCHMARK:START -->';
export const END = '<!-- BENCHMARK:END -->';

function resolvePersona(p) {
  if (typeof p === 'string') return BUILT_IN_PERSONAS.find((b) => b.id === p);
  return customPersona(p.custom);
}

/** Task-specific checks on a schema-valid summary. Returns a list of failures. */
export function checkTask(task, summary) {
  const failures = [];
  const want = LENGTHS[task.length].keyPoints;
  if (summary.key_points.length !== want) {
    failures.push(`expected ${want} key points, got ${summary.key_points.length}`);
  }
  const haystack = JSON.stringify(summary).toLowerCase();
  for (const group of task.mentionsAny || []) {
    if (!group.some((term) => haystack.includes(term.toLowerCase()))) {
      failures.push(`does not mention any of: ${group.join(', ')}`);
    }
  }
  for (const banned of task.mustNotContain || []) {
    if (haystack.includes(banned.toLowerCase())) failures.push(`contains "${banned}"`);
  }
  return failures;
}

export async function runBenchmark({ keys, models, runs = 1, tasks = TASKS, fetchImpl, log = () => {} }) {
  const records = [];
  for (const model of models) {
    for (const task of tasks) {
      const text = await readFile(path.join(HERE, 'fixtures', task.fixture), 'utf8');
      for (let run = 1; run <= runs; run++) {
        const rec = { model, task: task.id, run };
        try {
          const out = await summarize({
            apiKey: keys[getModel(model)?.provider],
            model,
            persona: resolvePersona(task.persona),
            length: task.length,
            page: { title: task.title, url: `https://example.test/${task.fixture}`, text },
            fetchImpl,
          });
          const failures = out.ok ? checkTask(task, out.summary) : out.errors;
          Object.assign(rec, {
            success: out.ok && failures.length === 0,
            validFirstTry: out.firstAttemptValid,
            validFinal: out.ok,
            attempts: out.attempts.length,
            latencyMs: Math.round(out.latencyMs),
            ttftMs: out.ttftMs == null ? null : Math.round(out.ttftMs),
            inputTokens: out.usage.input_tokens,
            outputTokens: out.usage.output_tokens,
            costUsd: out.costUsd,
            failures,
          });
        } catch (err) {
          Object.assign(rec, {
            success: false,
            validFirstTry: false,
            validFinal: false,
            attempts: 0,
            error: `${err.name}: ${err.message}`,
            failures: [`request failed: ${err.message}`],
          });
        }
        records.push(rec);
        log(
          `${rec.success ? 'PASS' : 'FAIL'}  ${model}  ${task.id}` +
            (rec.latencyMs != null ? `  ${rec.latencyMs} ms` : '') +
            (rec.failures.length ? `  [${rec.failures.join('; ')}]` : ''),
        );
      }
    }
  }
  return records;
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

export function aggregate(records) {
  const byModel = new Map();
  for (const r of records) {
    if (!byModel.has(r.model)) byModel.set(r.model, []);
    byModel.get(r.model).push(r);
  }
  return [...byModel.entries()].map(([model, rs]) => {
    const completed = rs.filter((r) => r.latencyMs != null);
    const count = (f) => rs.filter(f).length;
    const totalCost = completed.reduce((s, r) => s + r.costUsd, 0);
    return {
      model,
      runs: rs.length,
      success: count((r) => r.success),
      validFirstTry: count((r) => r.validFirstTry),
      validFinal: count((r) => r.validFinal),
      latencyP50: percentile(completed.map((r) => r.latencyMs), 50),
      latencyP95: percentile(completed.map((r) => r.latencyMs), 95),
      ttftP50: percentile(completed.filter((r) => r.ttftMs != null).map((r) => r.ttftMs), 50),
      costPerSummary: completed.length ? totalCost / completed.length : null,
      totalCost,
    };
  });
}

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}% (${n}/${d})` : 'n/a');
const secs = (ms) => (ms == null ? 'n/a' : `${(ms / 1000).toFixed(1)} s`);
const usd = (v) => (v == null ? 'n/a' : `$${v.toFixed(5)}`);

export function renderTable(rows, { date, runsPerTask, taskCount }) {
  const lines = [
    '| Model | Success | Valid JSON, first try | Valid JSON, after retry | Latency p50 | Latency p95 | First token p50 | Cost per summary |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => {
      const label = (getModel(r.model)?.name || r.model);
      return `| ${label} | ${pct(r.success, r.runs)} | ${pct(r.validFirstTry, r.runs)} | ${pct(r.validFinal, r.runs)} | ${secs(r.latencyP50)} | ${secs(r.latencyP95)} | ${secs(r.ttftP50)} | ${usd(r.costPerSummary)} |`;
    }),
    '',
    `Run on ${date}: ${taskCount} tasks × ${runsPerTask} run(s) per model. Total spend: ${rows
      .map((r) => `${(getModel(r.model)?.name || r.model)} ${usd(r.totalCost)}`)
      .join(', ')}.`,
  ];
  return lines.join('\n');
}

export function replaceBlock(readme, block) {
  const a = readme.indexOf(START);
  const b = readme.indexOf(END);
  if (a === -1 || b === -1 || b < a) throw new Error('README is missing the benchmark markers');
  return `${readme.slice(0, a + START.length)}\n${block}\n${readme.slice(b)}`;
}

/** Read provider keys from environment variables named in the provider registry. */
export function keysFromEnv(env) {
  const keys = {};
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const name = p.envVars.find((v) => env[v] && env[v].trim());
    if (name) keys[id] = env[name].trim();
  }
  return keys;
}

function parseArgs(argv) {
  const args = { models: null, runs: 1, write: true };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--models') args.models = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (argv[i] === '--runs') args.runs = Math.max(1, parseInt(argv[++i], 10) || 1);
    else if (argv[i] === '--no-write') args.write = false;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

/** Read KEY=value lines from a .env file next to the project without overriding the environment. */
function loadDotEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (!(m[1] in process.env)) process.env[m[1]] = value;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  loadDotEnv(path.join(HERE, '..', '.env'));
  const keys = keysFromEnv(process.env);
  if (!Object.keys(keys).length) {
    console.error('Set at least one of ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY to run the benchmark.');
    process.exit(1);
  }
  args.models = args.models || availableModels(keys).map((m) => m.id);
  const unknown = args.models.filter((m) => !getModel(m));
  if (unknown.length) {
    console.error(`Unknown model: ${unknown.join(', ')}. Add it to core/models.js first.`);
    process.exit(1);
  }
  const noKey = args.models.filter((m) => !keys[getModel(m).provider]);
  if (noKey.length) {
    console.error(`No API key in the environment for: ${noKey.join(', ')}.`);
    process.exit(1);
  }

  console.log(`Running ${TASKS.length} tasks × ${args.runs} run(s) on: ${args.models.join(', ')}\n`);
  const records = await runBenchmark({ keys, models: args.models, runs: args.runs, log: console.log });
  const rows = aggregate(records);
  const info = { date: new Date().toISOString().slice(0, 10), runsPerTask: args.runs, taskCount: TASKS.length };
  const table = renderTable(rows, info);
  console.log(`\n${table}\n`);

  if (args.write) {
    await writeFile(path.join(HERE, 'results.json'), JSON.stringify({ ...info, summary: rows, records }, null, 2) + '\n');
    const readmePath = path.join(ROOT, 'README.md');
    await writeFile(readmePath, replaceBlock(await readFile(readmePath, 'utf8'), table));
    console.log('Wrote eval/results.json and updated the table in README.md.');
  }
  // A request-level failure (bad key, network) should fail the command.
  if (records.some((r) => r.error)) process.exitCode = 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
