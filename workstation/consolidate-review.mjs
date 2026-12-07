// `run.sh consolidate review [--project <name>]... [--global] [--stale-days <n>] [--model-pass]
// [--format json|md]`: a read-only review of the notes (lib/note-review.mjs) that lists notes that
// look duplicated, contradicted or stale, with the reason for each. It never writes to the clone,
// to consolidate.json or to the run log. The fixed checks need no model and no network; their
// only Git call is one read-only `git log`. The optional model pass (`--model-pass`, only with a
// named scope) gives the consolidation model a copy of one scope at a time in a private work
// folder under <stateDir>/review and reads its answer from that folder, which is then removed.
// run.sh starts it without a lock.

import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './lib/config.mjs';
import { git } from './lib/git.mjs';
import { modelArgs, renderPrompt, runModel } from './lib/model-run.mjs';
import { INDEX, NOTE_NAME_RE, stubTarget } from './lib/notes.mjs';
import {
  FIXED_KINDS, MAX_STALE_DAYS, REVIEW_KINDS, REVIEW_SCHEMA_VERSION, STALE_DAYS, parseModelAnswer, reviewScope, reviewSummary,
} from './lib/note-review.mjs';
import { GLOBAL, cloneProblem, isPlainName, listProjects, liveFolder, scopeFolder } from './lib/scopes.mjs';
import { noteFiles, readRegular } from './lib/workdir.mjs';

export const REVIEW_USAGE = 'usage: run.sh consolidate review [--project <name>]... [--global] [--stale-days <n>] [--model-pass] [--format json|md]';
const ANSWER = 'review.json';
const MAX_ANSWER_BYTES = 256 * 1024;
const GIT_TIMEOUT_MS = 120_000;
const STOP_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const SIGNALS = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 };

export function parseReviewArgs(argv) {
  const projects = [];
  let global = false;
  let format = null;
  let staleDays = null;
  let modelPass = false;
  for (let i = 0; i < argv.length; i++) {
    const [arg, value] = [argv[i], argv[i + 1]];
    if (arg === '--project' && isPlainName(value ?? '') && !projects.includes(value)) {
      projects.push(value);
      i += 1;
    } else if (arg === '--global' && !global) {
      global = true;
    } else if (arg === '--format' && format === null && ['json', 'md'].includes(value)) {
      format = value;
      i += 1;
    } else if (arg === '--stale-days' && staleDays === null && /^[1-9]\d{0,3}$/.test(value ?? '') && Number(value) <= MAX_STALE_DAYS) {
      staleDays = Number(value);
      i += 1;
    } else if (arg === '--model-pass' && !modelPass) {
      modelPass = true;
    } else {
      return null;
    }
  }
  // The model pass costs money per scope: it runs only on scopes named on the command line.
  if (modelPass && projects.length === 0 && !global) return null;
  return { projects, global, format: format ?? 'md', staleDays: staleDays ?? STALE_DAYS, modelPass };
}

// The last commit time of every file under global/ and projects/, by its path in the clone, from
// one `git log` (newest first, so a path's first time is its last change). Null when Git fails.
function lastChanges(repoDir) {
  const r = git(repoDir, ['log', '--no-renames', '--format=@%cI', '--name-only', '--', GLOBAL, 'projects'], { allowFail: true, timeoutMs: GIT_TIMEOUT_MS });
  if (r.code !== 0) return null;
  const times = new Map();
  let time = null;
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('@')) time = line.slice(1);
    else if (line !== '' && time !== null && !times.has(line)) times.set(line, time);
  }
  return times;
}

const stampOf = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

// The model pass of one scope: a copy of its note files in a private work folder, one model run
// told to write its answer to review.json there, and the answer checked against the scope's files.
async function modelPass(config, scope, files, runDir, signal) {
  const c = config.consolidate;
  const work = join(runDir, scope === GLOBAL ? 'global' : `project-${scope}`);
  mkdirSync(work, { mode: 0o700 });
  chmodSync(work, 0o700);
  const names = new Set();
  for (const [name, buf] of files) {
    if (!NOTE_NAME_RE.test(name)) continue;
    writeFileSync(join(work, name), buf, { mode: 0o600, flag: 'wx' });
    if (name !== INDEX && stubTarget(buf.toString('utf8')) === null) names.add(name);
  }
  const result = { stopReason: 'skipped', costUsd: 0, dropped: 0, error: null, findings: [] };
  // A scope without notes has nothing to compare: no model run, no cost.
  if (names.size < 2) return result;
  const m = await runModel({
    command: c.command,
    args: modelArgs({ prompt: renderPrompt('review', { answer: ANSWER }), model: c.model, maxTurns: c.maxTurns, maxBudgetUsd: c.maxBudgetUsd }),
    cwd: work, env: c.env, timeoutMs: c.timeoutMinutes * 60 * 1000, signal,
  });
  result.stopReason = STOP_RE.test(m.stopReason) ? m.stopReason : 'unknown';
  result.costUsd = typeof m.costUsd === 'number' && m.costUsd >= 0 ? m.costUsd : null;
  if (result.stopReason !== 'completed') {
    result.error = `the model stopped: ${result.stopReason}`;
    return result;
  }
  const answer = readRegular(join(work, ANSWER), null, { maxBytes: MAX_ANSWER_BYTES });
  if (answer === null) {
    result.error = `the model wrote no ${ANSWER}`;
    return result;
  }
  try {
    const parsed = parseModelAnswer(answer.toString('utf8'), { scope, names });
    result.findings = parsed.findings;
    result.dropped = parsed.dropped;
  } catch (err) {
    result.error = err.message;
  }
  return result;
}

export async function review({ config, args, now }) {
  const problem = cloneProblem(config);
  if (problem) throw new Error(problem);
  if (args.modelPass && !config.consolidate) throw new Error('the model pass needs the consolidate block in the configuration');
  const named = [...(args.global ? [GLOBAL] : []), ...args.projects];
  const scopes = named.length > 0 ? named : [GLOBAL, ...listProjects(config)];
  for (const scope of new Set([GLOBAL, ...scopes])) {
    if (liveFolder(config, scope) === null && (scope !== GLOBAL || scopes.includes(GLOBAL))) throw new Error(`no scope folder ${scopeFolder(scope)}`);
  }
  const problems = [];
  const times = lastChanges(config.repoDir);
  if (times === null) problems.push('git log failed: the stale-date check was skipped');
  // global/ is read for links to it; when it is not a folder, it holds no notes.
  const globalDir = liveFolder(config, GLOBAL);
  const globalFiles = globalDir === null ? new Map() : noteFiles(globalDir);
  let runDir = null;
  const out = [];
  // A signal stops the model run (its own process group) and removes the copies before exiting.
  const abort = new AbortController();
  let stopped = null;
  const onSignal = (name) => {
    stopped ??= name;
    abort.abort();
  };
  const handlers = Object.keys(SIGNALS).map((name) => [name, () => onSignal(name)]);
  for (const [name, fn] of handlers) process.on(name, fn);
  try {
    for (const scope of scopes) {
      const files = scope === GLOBAL ? globalFiles : noteFiles(liveFolder(config, scope));
      const lastChanged = new Map();
      for (const name of files.keys()) {
        const t = times?.get(`${scopeFolder(scope)}/${name}`);
        if (t) lastChanged.set(name, t);
      }
      const findings = reviewScope({ scope, files, globalFiles, lastChanged, now, staleDays: times === null ? Infinity : args.staleDays });
      const notes = [...files.keys()].filter((n) => n !== INDEX).length;
      const entry = { scope, notes, findings, model: null };
      if (args.modelPass) {
        if (runDir === null) {
          const root = join(config.stateDir, 'review');
          mkdirSync(root, { recursive: true, mode: 0o700 });
          chmodSync(root, 0o700);
          runDir = join(root, `${stampOf(now)}-${process.pid}`);
          mkdirSync(runDir, { mode: 0o700 });
          runDir = realpathSync(runDir);
        }
        const m = await modelPass(config, scope, files, runDir, abort.signal);
        if (stopped !== null) break;
        entry.findings = [...findings, ...m.findings];
        entry.model = { stopReason: m.stopReason, costUsd: m.costUsd, dropped: m.dropped, error: m.error };
      }
      out.push(entry);
    }
  } finally {
    if (runDir !== null) rmSync(runDir, { recursive: true, force: true });
    for (const [name, fn] of handlers) process.off(name, fn);
  }
  if (stopped !== null) {
    const err = new Error(`stopped by ${stopped}; nothing was changed`);
    err.exitCode = 128 + SIGNALS[stopped];
    throw err;
  }
  const counts = Object.fromEntries(REVIEW_KINDS.map((k) => [k, out.reduce((a, s) => a + s.findings.filter((f) => f.kind === k).length, 0)]));
  const passes = out.filter((s) => s.model !== null);
  return {
    schemaVersion: REVIEW_SCHEMA_VERSION, host: config.host, generatedAt: now.toISOString(), staleDays: args.staleDays,
    kinds: args.modelPass ? REVIEW_KINDS : FIXED_KINDS, scopes: out, counts,
    modelPass: args.modelPass ? {
      scopes: passes.length,
      costUsd: passes.some((s) => s.model.costUsd === null) ? null : passes.reduce((a, s) => a + s.model.costUsd, 0),
      dropped: passes.reduce((a, s) => a + s.model.dropped, 0),
      failed: passes.filter((s) => s.model.error !== null).length,
    } : null,
    problems,
  };
}

async function main() {
  const args = parseReviewArgs(process.argv.slice(2));
  if (args === null) {
    const argv = process.argv.slice(2);
    const alone = argv.includes('--model-pass') && !argv.includes('--project') && !argv.includes('--global');
    process.stderr.write(`${REVIEW_USAGE}\n${alone ? '--model-pass needs --project or --global\n' : ''}`);
    return 2;
  }
  const config = loadConfig();
  if (config === null) {
    process.stderr.write('agent-memory is not enabled on this machine.\n');
    return 1;
  }
  try {
    const result = await review({ config, args, now: new Date() });
    process.stdout.write(args.format === 'json' ? `${JSON.stringify(result, null, 2)}\n` : reviewSummary(result));
    return result.modelPass?.failed > 0 ? 1 : 0;
  } catch (err) {
    process.stderr.write(`agent-memory consolidate review failed: ${String(err?.message ?? err).split('\n')[0]}\n`);
    return err?.exitCode ?? 1;
  }
}

const isMain = process.argv[1] !== undefined && (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (isMain) process.exitCode = await main();
