import { appendFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import {
  ALL_STATUS_WORDS, AWS_ERROR_RE, BRIDGE_DOWN_REASONS, FIELD_RE, NOT_USABLE, OWN_ERROR_TEXTS, realIsoTime,
} from './bridge-text.mjs';
import { canaryReason } from './canary-text.mjs';
import { readIndexEntries } from './domains.mjs';

export { BRIDGE_DOWN_REASONS };

const DEFAULT_CAP = 9000;

// The types of notes whose index lines are kept first when an index does not fit, in this order: the
// person's corrections and rules, then what they told about themselves.
const KEPT_FIRST = ['feedback', 'user'];
const keepRank = (type) => (KEPT_FIRST.includes(type) ? KEPT_FIRST.indexOf(type) : KEPT_FIRST.length);

// The lines of `entries` (readIndexEntries) chosen to fit in `room`, with `cost(line)` per line: lines of
// feedback notes first, then of user notes, then every other line (another type, none, a note that cannot be
// read, a line that is not an index line); within a rank the earlier line first. A line that does not fit is
// skipped and the next one tried. The chosen lines keep their MEMORY.md order.
function keptLines(entries, cost, room) {
  const order = entries.map((_, i) => i)
    .sort((a, b) => keepRank(entries[a].type) - keepRank(entries[b].type) || a - b);
  const kept = new Set();
  for (const i of order) {
    const c = cost(entries[i].line);
    if (c > room) continue;
    kept.add(i);
    room -= c;
  }
  return entries.filter((_, i) => kept.has(i)).map((e) => e.line);
}

function readGlobalIndex(repoDir) {
  try {
    return readFileSync(join(repoDir, 'global', 'MEMORY.md'), 'utf8');
  } catch {
    return '';
  }
}

// The sync's last success as a checked time (real, and not in the future), or null.
function syncSince(status, now) {
  return realIsoTime(status?.lastSuccess, now);
}

function lastSuccessIsStale(status, staleAfterSeconds, now) {
  const since = syncSince(status, now);
  return since === null || now.getTime() - Date.parse(since) > staleAfterSeconds * 1000;
}

// A count from a status file: a safe integer above 0 is printed (at most 9,999, larger is "more than
// 9,999"); anything else is 0 and gives no line.
function countText(value) {
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  return value > 9999 ? 'more than 9,999' : String(value);
}

// An identity read from a marker file (written by another machine) in the shape of `host/path`.
const IDENTITY_RE = /^[A-Za-z0-9][A-Za-z0-9._~@+:-]*(\/[A-Za-z0-9._~@+%:-]+)*$/;
const safeIdentity = (text) => {
  const first = shortIdentity(text);
  return IDENTITY_RE.test(first) ? first : 'unknown';
};
// The reason ensureLink gave for not linking: lower-case words and hyphens.
const safeLinkReason = (text) => (typeof text === 'string' && /^[a-z-]{1,30}$/.test(text) ? text : 'unknown');

// An identity read from a marker file: its first line, at most 200 characters.
const shortIdentity = (text) => String(text).split(/\r?\n/)[0].slice(0, 200);

const capped = (text, cap) => (text.length <= cap ? text : text.slice(0, cap));

// ---- Bridge health. Only text that passes a strict check is put into a line: a time, a status
// word, an AwsError message or a fixed text of bridge down. Anything else is the word "failed".

const BRIDGE_DOWN_FIXED = new Set(BRIDGE_DOWN_REASONS);
const BRIDGE_WORDS = new Set([...ALL_STATUS_WORDS, ...OWN_ERROR_TEXTS]);

const safeReason = (value) => {
  if (typeof value !== 'string') return 'failed';
  return BRIDGE_WORDS.has(value) || AWS_ERROR_RE.test(value) || BRIDGE_DOWN_FIXED.has(value) ? value : 'failed';
};

const HINTS = {
  diverged: 'Clone the notes repository afresh.',
  'not-synced': 'This clone holds commits the remote does not; check that the sync succeeds.',
};
const UNUSABLE_HINT = 'Check the agents clone and its marker file .agent-memory-mirror.';

// The time a step has been failing since, as printed: its last success when that is a valid time;
// when the last success is there but not valid (a clock correction), the start of the failures when
// that is valid; otherwise null ("it was set up").
function stepSince(step, now) {
  const ok = realIsoTime(step.lastSuccess, now);
  if (ok !== null || step.lastSuccess == null) return ok;
  return realIsoTime(step.failingSince, now);
}

// A step's failure has lasted past the stale window: its last success is missing or older than the
// window; with no success at all, the first failed run is what counts.
function stepIsStale(step, staleAfterSeconds, now) {
  const since = stepSince(step, now) ?? (step.lastSuccess == null ? realIsoTime(step.failingSince, now) : null);
  if (since === null) return true;
  return now.getTime() - Date.parse(since) > staleAfterSeconds * 1000;
}

function bridgeLines(config, status, now) {
  const lines = [];
  const problem = config.bridgeProblem;
  if (typeof problem === 'string' && problem !== '') {
    lines.push(`WARNING: the bridge block in the agent-memory config is invalid (${FIELD_RE.test(problem) ? problem : 'unknown'}); the bridge is off.`);
  }
  const bridge = config.bridge ?? null;
  const steps = status?.bridge;
  if (bridge === null || steps === null || typeof steps !== 'object') return lines;
  const configured = { up: bridge.up === true, down: typeof bridge.agentsRepoDir === 'string' && bridge.agentsRepoDir !== '' };
  for (const [key, label] of [['up', 'to S3'], ['down', 'agent notes']]) {
    const step = steps[key];
    if (!configured[key] || step === null || typeof step !== 'object' || step.ok !== false) continue;
    if (!stepIsStale(step, config.staleAfterSeconds, now)) continue;
    const reason = safeReason(step.error);
    const hint = reason.startsWith(NOT_USABLE) ? UNUSABLE_HINT : (HINTS[reason] ?? null);
    lines.push(`WARNING: the memory bridge (${label}) has not succeeded since ${stepSince(step, now) ?? 'it was set up'}: ${reason}.${hint ? ` ${hint}` : ''}`);
  }
  return lines;
}

// ---- Canary health. The record is a file on disk, so only a real time, a number list or an error
// text that passes its check is put into a line; anything else is a fixed word.

const CANARY_STALE_MS = 3 * 24 * 3600 * 1000;

// canary.json as an object, or null when there is no file; a file that cannot be read as a record
// is an empty record (it counts as a failed run of an unknown time).
function readCanary(stateDir) {
  let text;
  try {
    text = readFileSync(join(stateDir, 'canary.json'), 'utf8');
  } catch {
    return null;
  }
  try {
    const record = JSON.parse(text);
    return record !== null && typeof record === 'object' && !Array.isArray(record) ? record : {};
  } catch {
    return {};
  }
}

function canaryLines(config, now) {
  const problem = config.canaryProblem;
  if (typeof problem === 'string' && problem !== '') {
    return [`WARNING: the canary block in the agent-memory config is invalid (${FIELD_RE.test(problem) ? problem : 'unknown'}); the canary is off.`];
  }
  const canary = config.canary ?? null;
  if (canary === null) return [];
  const record = readCanary(config.stateDir);
  if (record === null) {
    // A schedule and no result yet: the timer has not run (setup.sh not run again, units not
    // enabled, a schedule systemd rejected, a run that stops before it records anything).
    return typeof canary.schedule === 'string' && canary.schedule !== '' ? ['WARNING: the memory API canary is configured but has not run yet.'] : [];
  }
  if (record.ok !== true) {
    return [`WARNING: the memory API canary failed at ${realIsoTime(record.lastRun, now) ?? 'an unknown time'}: ${canaryReason(record)}.`];
  }
  if (typeof canary.schedule !== 'string' || canary.schedule === '') return [];
  const since = realIsoTime(record.lastSuccess, now);
  if (since !== null && now.getTime() - Date.parse(since) <= CANARY_STALE_MS) return [];
  return [`WARNING: the memory API canary has not passed since ${since ?? 'it was set up'}.`];
}

// Sync health lines shared by both context builders: stale sync, bridge health, canary health,
// quarantine, marker conflicts, conflict count.
function statusLines(config, status, now) {
  const { stateDir, staleAfterSeconds } = config;
  const lines = [];
  if (lastSuccessIsStale(status, staleAfterSeconds, now)) {
    lines.push(`WARNING: memory sync has not succeeded since ${syncSince(status, now) ?? 'it was set up'}. Notes written now stay on this machine until it recovers.`);
  }
  lines.push(...bridgeLines(config, status, now));
  lines.push(...canaryLines(config, now));
  const quarantined = countText(status?.quarantineCount);
  if (quarantined !== null) {
    lines.push(`WARNING: the secret scan set aside ${quarantined} file(s) in ${stateDir}/quarantine. Review them.`);
  }
  const markerConflicts = Array.isArray(status?.markerConflicts) ? Math.min(status.markerConflicts.length, 9999) : 0;
  if (markerConflicts > 0) {
    lines.push(`WARNING: ${markerConflicts} project folder(s) were claimed by a different repository on another machine. Notes written here before that may be mixed in; see ${stateDir}/status.json.`);
  }
  const conflicts = countText(status?.conflictCount);
  if (conflicts !== null) {
    lines.push(`Note: ${conflicts} note(s) changed on two machines; both versions were kept as *.conflict-*.md.`);
  }
  return lines;
}

// Said to a session whose repository has no shareable `origin` but whose notes are shared.
const localShareLine = (identity) => `This repository has no shareable "origin" remote, so its project notes are shared under this machine's identity (${safeIdentity(identity)}); a directory with the same name on another machine is not linked to them.`;

// Said to every session on a synced machine: notes are files in the clone. A note written through
// the memory API's write tool lands in agents/<agent>/ in the API's store instead, so it never
// reaches these folders and is never consolidated. `what` is what to write, `folders` where.
const writeRouteLine = (what, folders) => `On this machine, write ${what} as files in ${folders.join(' or ')}, not with the memory API's write tool (memory_write): what it writes goes to agents/<agent>/ in the memory API's store and never appears in ${folders.length === 1 ? 'this folder' : 'these folders'}.`;

// The text a session sees at start. Never longer than `cap` characters.
// `unusableName`: the directory is a repository whose name cannot be a project name.
// `linkSkipped`: the reason ensureLink gave for not linking the memory folder, or null.
// `localShare`: the machine-bound identity the folder was bound with, or null.
export function buildSessionContext({
  config, status, project, repoOk, identity, unusableName = false, linkSkipped = null, localShare = null,
  now = new Date(), cap = DEFAULT_CAP,
}) {
  const { repoDir } = config;
  if (!repoOk) {
    return capped(unusableCloneWarning(repoDir), cap);
  }
  const lines = [
    `Shared memory is on. Notes under ${repoDir} are synced between machines every few minutes.`,
    `Facts that apply across projects belong in ${repoDir}/global/, in the same format as project memory: one fact per file plus one line in MEMORY.md.`,
    writeRouteLine('notes', ['your memory directory', `${repoDir}/global/`]),
  ];
  if (project === null) {
    lines.push(unusableName
      ? "This repository's directory name cannot be used as a project name, so its memory stays on this machine."
      : 'This directory is not inside a Git repository, so its memory stays on this machine.');
  }
  if (identity?.reason === 'no-identity') {
    lines.push('This repository has no shareable "origin" remote and its path cannot form a machine identity, so its memory stays on this machine.');
  }
  if (localShare !== null) lines.push(localShareLine(localShare));
  if (linkSkipped) {
    lines.push(`This repository's memory folder could not be linked (${safeLinkReason(linkSkipped)}), so its memory stays on this machine.`);
  }
  if (identity?.reason === 'mismatch') {
    const expected = safeIdentity(identity.expected);
    lines.push(identity.linked
      ? `WARNING: this repository's remote no longer matches the project its memory is linked to (${expected}).`
      : `This repository shares its name with another project in shared memory (${expected}), so its memory stays on this machine.`);
  }
  lines.push(...statusLines(config, status, now));
  lines.push('Global index:');
  const header = `${lines.join('\n')}\n`;

  const rawIndex = readGlobalIndex(repoDir).trimEnd();
  // Tags are added to the text, never to MEMORY.md; the cap below applies to the tagged lines.
  const entries = rawIndex === '' ? [] : readIndexEntries(rawIndex.split('\n'), join(repoDir, 'global'));
  const index = entries.map((e) => e.line).join('\n');
  if (index === '') return capped(`${header}(empty)\n`, cap);
  if (header.length + index.length + 1 <= cap) return `${header}${index}\n`;

  const footer = `[truncated; full index: ${repoDir}/global/MEMORY.md]\n`;
  const kept = keptLines(entries, (l) => l.length + 1, cap - header.length - footer.length);
  // When the fixed lines alone are too long, the text is cut to the cap.
  return capped(`${header}${kept.map((l) => `${l}\n`).join('')}${footer}`, cap);
}

// Budget for Codex and Kiro hook output, measured by textCost.
export const TOOL_BUDGET = 7200;

// Rough token cost of one UTF-16 code unit: 1 for ASCII (three per token), 5 for any other.
const unitCost = (code) => (code <= 0x7f ? 1 : 5);

export function textCost(text) {
  let cost = 0;
  for (let i = 0; i < text.length; i++) cost += unitCost(text.charCodeAt(i));
  return cost;
}

// The longest prefix of `text` that, with a final newline, costs at most `budget`. It never
// ends between the two halves of a surrogate pair.
function cutToBudget(text, budget) {
  if (budget < 1) return '';
  let cost = 0;
  let end = 0;
  while (end < text.length && cost + unitCost(text.charCodeAt(end)) <= budget - 1) {
    cost += unitCost(text.charCodeAt(end));
    end++;
  }
  const last = text.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end--;
  const cut = text.slice(0, end);
  return cut.endsWith('\n') ? cut : `${cut}\n`;
}

const withinBudget = (text, budget) => (textCost(text) <= budget ? text : cutToBudget(text, budget));

function readLines(path) {
  try {
    const text = readFileSync(path, 'utf8').trimEnd();
    return text === '' ? [] : text.split('\n');
  } catch {
    return [];
  }
}

const NO_PROJECT_REASONS = {
  'not-a-repository': () => 'This directory is not inside a Git repository, so it has no project notes.',
  'unusable-name': () => "This repository's directory name cannot be used as a project name, so it has no project notes.",
  'no-identity': () => 'This repository has no shareable "origin" remote and its path cannot form a machine identity, so it has no project notes.',
  mismatch: (expected) => `This repository shares its name with another project in shared memory${expected === null ? '' : ` (${safeIdentity(expected)})`}, so it has no project notes.`,
};

// Lines of an index (`readIndexEntries`) that fit in `allowance` cost units, each line counted with its
// newline. When not all fit, the lines are chosen by keptLines and a truncation footer is appended and
// counted too.
function fitIndex(entries, path, allowance) {
  const lineCost = (l) => textCost(l) + 1;
  const lines = entries.map((e) => e.line);
  if (lines.reduce((sum, l) => sum + lineCost(l), 0) <= allowance) return lines;
  const footer = `[truncated; full index: ${path}]`;
  const room = allowance - lineCost(footer);
  if (room < 0) return [];
  return [...keptLines(entries, lineCost, room), footer];
}

// The text a Codex or Kiro session sees at start, ending in a newline. Its textCost never
// exceeds `budget`.
// `project`: the bound project name, or null; `reason` says why it is null.
export function buildToolContext({
  config, status, project, repoOk, reason = null, expected = null, localShare = null, now = new Date(), budget = TOOL_BUDGET,
}) {
  const { repoDir } = config;
  if (!repoOk) return withinBudget(unusableCloneWarning(repoDir), budget);

  const globalPath = `${repoDir}/global/MEMORY.md`;
  const projectPath = project === null ? null : `${repoDir}/projects/${project}/MEMORY.md`;
  const head = [
    `Shared memory is on. Notes under ${repoDir} are synced between machines every few minutes.`,
    project === null
      ? `Notes for all projects: ${repoDir}/global/.`
      : `Project notes for this repository: ${repoDir}/projects/${project}/ — notes for all projects: ${repoDir}/global/.`,
    'To remember a fact, add one Markdown file with `name`, `description` and `metadata.type` (user, feedback, project or reference) frontmatter, and one line for it in that folder\'s MEMORY.md. Open a note when its index line is relevant.',
    // Without a project folder only cross-project facts have a place; project facts must not land in global/.
    project === null
      ? writeRouteLine('facts that apply across projects', [`${repoDir}/global/`])
      : writeRouteLine('notes', [`${repoDir}/projects/${project}/`, `${repoDir}/global/`]),
  ];
  if (project === null && NO_PROJECT_REASONS[reason]) head.push(NO_PROJECT_REASONS[reason](expected));
  if (project !== null && localShare !== null) head.push(localShareLine(localShare));
  head.push(...statusLines(config, status, now));

  // Each index line is tagged from the note in its own folder; MEMORY.md itself is not changed.
  const sections = [];
  if (project !== null) {
    const projectDir = `${repoDir}/projects/${project}`;
    sections.push({ title: `Project index (${projectPath}):`, path: projectPath, entries: readIndexEntries(readLines(projectPath), projectDir) });
  }
  sections.push({ title: `Global index (${globalPath}):`, path: globalPath, entries: readIndexEntries(readLines(globalPath), `${repoDir}/global`) });

  // Fixed text: everything except index lines (an empty index shows its placeholder).
  const fixedParts = [`${head.join('\n')}\n`];
  for (const s of sections) fixedParts.push(`${s.title}\n`, ...(s.entries.length === 0 ? ['(empty)\n'] : []));
  const fixed = fixedParts.join('');
  const left = budget - textCost(fixed);
  if (left < 0) return cutToBudget(fixed, budget);

  const fullCost = (s) => s.entries.reduce((sum, e) => sum + textCost(e.line) + 1, 0);
  const share = Math.floor(left / 2);
  const allowance = sections.map(() => share);
  if (sections.length === 2) {
    if (fullCost(sections[0]) <= share) allowance[1] = left - fullCost(sections[0]);
    else if (fullCost(sections[1]) <= share) allowance[0] = left - fullCost(sections[1]);
  } else {
    allowance[0] = left;
  }

  const out = [`${head.join('\n')}\n`];
  sections.forEach((s, i) => {
    out.push(`${s.title}\n`);
    if (s.entries.length === 0) out.push('(empty)\n');
    else out.push(...fitIndex(s.entries, s.path, allowance[i]).map((l) => `${l}\n`));
  });
  return out.join('');
}

function unusableCloneWarning(repoDir) {
  return `WARNING: shared memory is enabled but ${repoDir} is not a usable clone. Notes written now stay local. Run setup.sh from agent-memory-kit.\n`;
}

// True when filePath, followed through symbolic links, lies inside dir. The file
// itself may not exist yet: its nearest existing ancestor is resolved instead.
export function isInside(filePath, dir) {
  try {
    let head = resolve(filePath);
    const tail = [];
    for (;;) {
      try {
        head = realpathSync(head);
        break;
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
        const parent = dirname(head);
        if (parent === head) return false;
        tail.unshift(basename(head));
        head = parent;
      }
    }
    const real = join(head, ...tail);
    const root = realpathSync(dir);
    return real === root || real.startsWith(root.endsWith(sep) ? root : root + sep);
  } catch {
    return false;
  }
}

// Appends one line to <stateDir>/hook-errors.log. Callers pass a fixed or
// file-system message, never hook input or scanned text. Failures are ignored.
export function logHookError(stateDir, driver, message, now = new Date()) {
  try {
    const text = String(message).split('\n')[0].slice(0, 300);
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    appendFileSync(join(stateDir, 'hook-errors.log'), `${now.toISOString()} ${driver} ${text}\n`, { mode: 0o600 });
  } catch {
    // Nothing more can be done.
  }
}
