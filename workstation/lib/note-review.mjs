// `run.sh consolidate review`: a read-only review of a scope's notes that lists what a person may
// want to fix, merge or retire, with the reason for each, and never changes a note. Fixed checks
// (no model) on the files of a scope, and the checking of the optional model pass's answer. No
// file, Git, model or network access of its own: the command reads the files and passes them in.

import { INDEX, NOTE_NAME_RE, indexRefs, parseNote, stubTarget } from './notes.mjs';
import { scanText } from './secret-scan.mjs';
import { bodyOf } from './workdir.mjs';

// The version of the JSON output's form. It changes only with a change that breaks a reader.
export const REVIEW_SCHEMA_VERSION = 1;
// The kinds of a finding: the fixed checks, then the model pass.
export const FIXED_KINDS = Object.freeze(['missing-file', 'unlisted', 'unresolved-link', 'same-name', 'similar-description', 'stale-date']);
export const MODEL_KINDS = Object.freeze(['contradiction', 'superseded']);
export const REVIEW_KINDS = Object.freeze([...FIXED_KINDS, ...MODEL_KINDS]);
// A note not changed for this many days that names no later date is listed as stale.
export const STALE_DAYS = 180;
export const MAX_STALE_DAYS = 3650;
// Two descriptions are nearly the same when they share this share of their words, with at least
// SIMILAR_MIN_WORDS words each.
const SIMILAR_SHARE = 0.8;
const SIMILAR_MIN_WORDS = 6;
// A description of fewer words ("issue") says too little to call two notes the same.
const SAME_MIN_WORDS = 3;
const MAX_REASON_CHARS = 300;
const DAY_MS = 24 * 3600 * 1000;
// What output shows instead of a name or a reason that looks like a credential.
export const WITHHELD = '(withheld)';

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const text = (buf) => buf.toString('utf8');
// Control characters (an escape sequence would act on the terminal) and bidirectional overrides
// (they reorder what is shown) become `?`.
const UNSAFE_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const safe = (value) => (scanText(String(value)).length > 0 ? WITHHELD : String(value).replace(UNSAFE_RE, '?'));

// `[[name]]` or `[[global:name]]`; a name written with `.md` names the same note.
const LINK_RE = /\[\[(?:(global):)?([^\]\n|]{1,200})\]\]/g;
// Code is not read for links: a fenced block, then an inline span.
const FENCE_RE = /^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm;
const SPAN_RE = /`[^`\n]*`/g;
const DATE_RE = /(?<![\d-])(\d{4})-(\d\d)-(\d\d)(?![\d-])/g;
const WORD_RE = /[\p{L}\p{N}]+/gu;

const noteName = (name) => (name.endsWith('.md') ? name : `${name}.md`);
const wordsOf = (str) => (String(str ?? '').toLowerCase().match(WORD_RE) ?? []);

// The dates a text names (YYYY-MM-DD, a real calendar day), as times.
function datesIn(str) {
  const out = [];
  for (const m of str.matchAll(DATE_RE)) {
    const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`);
    const d = new Date(t);
    if (Number.isFinite(t) && d.getUTCDate() === Number(m[3]) && d.getUTCMonth() + 1 === Number(m[2])) out.push(t);
  }
  return out;
}

// Counted in distinct words, so that a description that repeats one word is not long enough.
function similar(a, b) {
  const [sa, sb] = [new Set(a), new Set(b)];
  if (sa.size < SIMILAR_MIN_WORDS || sb.size < SIMILAR_MIN_WORDS) return false;
  let shared = 0;
  for (const w of sa) if (sb.has(w)) shared += 1;
  return shared / new Set([...sa, ...sb]).size >= SIMILAR_SHARE;
}

const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

// The scope's note names a note's body links to, as `](name.md)` or `[[name]]`, outside code.
function localLinks(note) {
  const body = bodyOf(note).replace(FENCE_RE, '').replace(SPAN_RE, '');
  const out = indexRefs(body);
  for (const m of body.matchAll(LINK_RE)) if (!m[1]) out.add(noteName(m[2].trim()));
  return out;
}

// The fixed checks of one scope. `files`: the scope's note files (name to bytes, as noteFiles reads
// them); `globalFiles`: global/'s, for a link to `[[global:name]]` (the same map for global/
// itself); `lastChanged`: a file's last commit time (ISO) by name, absent for a file without one;
// `now` a time. A retired note (`MOVED TO [[…]]`) is not reviewed: Organize checks it. Findings are
// `{ scope, file, kind, reason, related }`, in the order of FIXED_KINDS, then by file.
export function reviewScope({ scope, files, globalFiles, lastChanged = new Map(), now, staleDays = STALE_DAYS }) {
  const findings = [];
  const add = (kind, file, reason, related = []) => findings.push({ scope, file: safe(file), kind, reason, related: related.map(safe) });
  const index = files.get(INDEX);
  const refs = index ? indexRefs(text(index)) : new Set();
  const notes = [...files].filter(([name, buf]) => name !== INDEX && NOTE_NAME_RE.test(name) && stubTarget(text(buf)) === null)
    .sort(([a], [b]) => byName(a, b));

  for (const ref of [...refs].sort(byName)) {
    if (!files.has(ref)) add('missing-file', ref, `${INDEX} links to a file that does not exist`);
  }
  // A note that a listed note links to is found from the index too: a session may keep a long
  // index short by moving lines into a sub-index note that the index lists. One level only.
  const reached = new Set(refs);
  for (const ref of refs) {
    const buf = files.get(ref);
    if (buf && ref !== INDEX) for (const name of localLinks(text(buf))) reached.add(name);
  }
  for (const [name] of notes) {
    if (!reached.has(name)) add('unlisted', name, `no line in ${INDEX} or in a note it lists`);
  }
  for (const [name, buf] of notes) {
    const body = bodyOf(text(buf)).replace(FENCE_RE, '').replace(SPAN_RE, '');
    const missing = new Set();
    for (const m of body.matchAll(LINK_RE)) {
      const target = noteName(m[2].trim());
      const found = m[1] ? globalFiles.has(target) : files.has(target) || globalFiles.has(target);
      if (!found) missing.add(`${m[1] ? 'global:' : ''}${m[2].trim()}`);
    }
    for (const link of [...missing].sort(byName)) add('unresolved-link', name, `[[${safe(link)}]] names no note`);
  }

  const meta = notes.map(([name, buf]) => {
    const note = parseNote(text(buf));
    return { name, title: (note.name ?? '').trim().toLowerCase(), words: wordsOf(note.description), description: (note.description ?? '').trim() };
  });
  for (let i = 0; i < meta.length; i++) {
    for (let j = i + 1; j < meta.length; j++) {
      const [a, b] = [meta[i], meta[j]];
      if (a.title !== '' && a.title === b.title) add('same-name', a.name, 'the same name as another note', [b.name]);
      else if (a.words.length >= SAME_MIN_WORDS && (a.words.join(' ') === b.words.join(' ') || similar(a.words, b.words))) {
        add('similar-description', a.name, a.words.join(' ') === b.words.join(' ') ? 'the same description as another note' : 'nearly the same description as another note', [b.name]);
      }
    }
  }

  const limit = now.getTime() - staleDays * DAY_MS;
  for (const [name, buf] of notes) {
    const changed = Date.parse(lastChanged.get(name) ?? '');
    if (!Number.isFinite(changed) || changed >= limit) continue;
    const dates = datesIn(bodyOf(text(buf)));
    if (dates.length === 0) continue;
    const latest = Math.max(...dates);
    if (latest < limit) add('stale-date', name, `not changed since ${dayOf(changed)}; the latest date it names is ${dayOf(latest)}`);
  }
  const order = (f) => FIXED_KINDS.indexOf(f.kind);
  return findings.sort((a, b) => order(a) - order(b) || byName(a.file, b.file));
}

// The model pass's answer for one scope: `{ "findings": [{ "kind", "files": [a, b], "reason" }] }`.
// `names` is the set of the scope's note file names. A finding is kept only with a known kind, two
// different files of the scope (`superseded`: the older note first) and a reason; the reason is cut
// to one line of MAX_REASON_CHARS and withheld when it looks like a credential. Throws on an answer
// that is not such an object; returns the findings kept and how many were dropped.
export function parseModelAnswer(answer, { scope, names }) {
  let data;
  try {
    data = JSON.parse(answer);
  } catch {
    throw new Error('the answer is not JSON');
  }
  if (data === null || typeof data !== 'object' || !Array.isArray(data.findings)) throw new Error('the answer has no findings list');
  const findings = [];
  let dropped = 0;
  for (const f of data.findings) {
    const files = Array.isArray(f?.files) ? f.files : [];
    const ok = MODEL_KINDS.includes(f?.kind) && files.length === 2 && files.every((n) => typeof n === 'string' && names.has(n))
      && files[0] !== files[1] && typeof f.reason === 'string' && f.reason.trim() !== '';
    if (!ok) {
      dropped += 1;
      continue;
    }
    const line = f.reason.replace(/\s+/g, ' ').trim();
    const reason = line.length > MAX_REASON_CHARS ? `${line.slice(0, MAX_REASON_CHARS)}…` : line;
    findings.push({ scope, file: safe(files[0]), kind: f.kind, reason: safe(reason), related: [safe(files[1])] });
  }
  return { findings, dropped };
}

// The text of a review for a terminal: the findings grouped by scope, then the totals.
export function reviewSummary(review) {
  const lines = [];
  for (const s of review.scopes) {
    if (s.findings.length === 0 && !s.model?.error) continue;
    lines.push(`${s.scope === 'global' ? 'global/' : `projects/${s.scope}`}: ${s.findings.length} finding(s) in ${s.notes} note(s)`);
    for (const f of s.findings) {
      lines.push(`  - ${f.kind} ${f.file}${f.related.length > 0 ? ` (with ${f.related.join(', ')})` : ''}: ${f.reason}`);
    }
    if (s.model?.error) lines.push(`  - model pass failed: ${s.model.error}`);
  }
  const total = review.scopes.reduce((a, s) => a + s.findings.length, 0);
  const withFindings = review.scopes.filter((s) => s.findings.length > 0).length;
  lines.push(`${review.scopes.length} scope(s) reviewed, ${withFindings} with findings, ${total} finding(s).`);
  const counts = Object.entries(review.counts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`);
  if (counts.length > 0) lines.push(`By kind: ${counts.join(', ')}.`);
  if (review.modelPass) {
    const cost = review.modelPass.costUsd;
    lines.push(`Model pass: ${review.modelPass.scopes} scope(s), cost USD ${cost === null ? 'unknown' : cost.toFixed(2)}${review.modelPass.dropped > 0 ? `, ${review.modelPass.dropped} answer(s) dropped (unknown kind or file)` : ''}.`);
  }
  for (const p of review.problems) lines.push(`Problem: ${p}`);
  lines.push('Nothing was changed.');
  return `${lines.join('\n')}\n`;
}
