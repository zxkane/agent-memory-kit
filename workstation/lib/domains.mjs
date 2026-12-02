// Note labels: the `domain` of a note, the private inputs that decide it, and the tags on index lines.
// Its imports are node built-ins and kit modules that have no side effects at import and load no AWS
// code, so that the session-start hook may use it.
import { join } from 'node:path';
import { AGENT_RE, INDEX, NOTE_NAME_RE, PROJECT_RE, parseNote, unquote } from './notes.mjs';
import { readRegular } from './workdir.mjs';

export const LABELS = Object.freeze(['work', 'personal', 'general']);

const MAX_DOMAINS_BYTES = 1024 * 1024;
const MAX_PERSONA_CHARS = 20000;
const MAX_NOTE_BYTES = 1024 * 1024;
// What may stand around the dash of an index line, and around and inside an author-written tag, without
// showing: white space other than CR and LF, control characters, format characters (zero-width
// characters, the soft hyphen, joiners) and the other default-ignorable characters (variation selectors,
// Hangul fillers, the combining grapheme joiner). One character class, so that a long run of them is
// matched once, not in every way it could split. U+2800 BRAILLE PATTERN BLANK only renders blank; it is
// not in the class.
const GAP = '[[\\s\\p{Cf}\\p{Cc}\\p{Default_Ignorable_Code_Point}]--[\\r\\n]]*';
// An index line that links a note of its folder, up to the em dash after the link: `- ` and the link
// (`link`, with the file name as `file`), then a gap (also none) and the dash. Everything after the dash
// is the hook, with whatever gap stands at its start (also none).
const TAG_LINE_RE = new RegExp(`^(?<link>- \\[[^\\]]*\\]\\((?<file>[A-Za-z0-9][A-Za-z0-9._\\-]*\\.md)\\))${GAP}—`, 'v');
const spaced = (word) => [...word].join(GAP);
// The start of a hook: the gap after the dash, then a run of `[work]` / `[personal]` tags (the group,
// empty when there is none) in any letter case, with the gaps between, inside and after them. The case
// folding also takes the Kelvin sign (U+212A) for `k` and the long s (U+017F) for `s`, which look like
// them; no other character folds to these letters, and other lookalikes (letters of other scripts,
// full-width brackets) are not tags.
const HOOK_START_RE = new RegExp(`^${GAP}((?:\\[${GAP}(?:${spaced('work')}|${spaced('personal')})${GAP}\\]${GAP})*)`, 'iv');
const SCOPE_RE = /^(?:global|projects\/([^/]+)|agents\/([^/]+))$/;

const bare = line => line.replace(/\r$/, '');

// Finds the frontmatter block and the metadata block in it, by parseNote's rules. Lines keep their `\r`.
// `children` holds the indexes of the indented lines under `metadata:`. A blank or white-space line
// belongs to the block when an indented line of it follows, as in YAML; it is not a child.
function locate(text) {
  const lines = String(text).split('\n');
  if (bare(lines[0]) !== '---') return { skip: 'no frontmatter' };
  const end = lines.findIndex((line, i) => i > 0 && bare(line) === '---');
  if (end === -1) return { skip: 'frontmatter not closed' };
  let meta = -1;
  for (let i = 1; i < end; i++) {
    if (!/^metadata:/.test(lines[i])) continue;
    if (!/^metadata:\s*$/.test(lines[i])) return { skip: 'metadata is not a block' };
    meta = i;
    break;
  }
  const children = [];
  if (meta !== -1) {
    for (let i = meta + 1; i < end; i++) {
      if (/^\s+\S/.test(lines[i])) children.push(i);
      else if (/\S/.test(lines[i])) break;
    }
  }
  return { lines, end, meta, children };
}

// The label under `metadata:`, or null when the note has none or a value outside LABELS.
export function readDomain(text) {
  const found = locate(text);
  if (found.skip) return null;
  for (const i of found.children) {
    const m = /^\s+domain:(.*)$/.exec(bare(found.lines[i]));
    if (m) {
      const value = unquote(m[1]);
      return LABELS.includes(value) ? value : null;
    }
  }
  return null;
}

// Writes `domain: <label>` under `metadata:`: replaces the first one, drops later ones, adds one when
// there is none, and adds the block when there is none. Everything else stays as it was.
export function setDomain(text, label) {
  if (!LABELS.includes(label)) throw new TypeError(`unknown label: ${label}`);
  const found = locate(text);
  if (found.skip) return { skip: found.skip };
  const { lines, end, meta, children } = found;
  const cr = bare(lines[0]) === lines[0] ? '' : '\r';
  const indentOf = i => /^\s*/.exec(lines[i])[0];
  const domainAt = children.filter(i => /^\s+domain:/.test(lines[i]));
  let out;
  if (meta === -1) {
    out = [...lines.slice(0, end), `metadata:${cr}`, `  domain: ${label}${cr}`, ...lines.slice(end)];
  } else if (domainAt.length) {
    out = lines.flatMap((line, i) => {
      if (i === domainAt[0]) return [`${indentOf(i)}domain: ${label}${cr}`];
      return domainAt.includes(i) ? [] : [line];
    });
  } else {
    const last = children.length ? children.at(-1) : meta;
    const indent = children.length ? indentOf(children[0]) : '  ';
    out = [...lines.slice(0, last + 1), `${indent}domain: ${label}${cr}`, ...lines.slice(last + 1)];
  }
  return { text: out.join('\n') };
}

function validScope(scope) {
  const m = SCOPE_RE.exec(scope);
  if (!m) return false;
  if (m[1] !== undefined) return PROJECT_RE.test(m[1]);
  if (m[2] !== undefined) return AGENT_RE.test(m[2]);
  return true;
}

function validException(path) {
  const slash = path.lastIndexOf('/');
  if (slash === -1) return false;
  const file = path.slice(slash + 1);
  return validScope(path.slice(0, slash)) && file !== INDEX && NOTE_NAME_RE.test(file);
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// Parses the private domains file. Names the first problem found; never throws.
export function parseDomains(text) {
  const fail = problem => ({ value: null, problem });
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return fail('not JSON');
  }
  if (!isObject(data)) return fail('not JSON');
  if (data.version !== 1) return fail('version');
  if (Object.keys(data).some(k => !['version', 'defaults', 'exceptions'].includes(k))) return fail('an unknown key');
  const maps = {};
  for (const [key, valid] of [['defaults', validScope], ['exceptions', validException]]) {
    if (!isObject(data[key])) return fail(key);
    for (const [name, label] of Object.entries(data[key])) {
      if (!valid(name) || !LABELS.includes(label)) return fail(key);
    }
    maps[key] = new Map(Object.entries(data[key]));
  }
  return { value: { defaults: maps.defaults, exceptions: maps.exceptions }, problem: null };
}

// The default label of a scope (`global`, `projects/<name>`, `agents/<agent>`).
export function scopeDefault(domains, scope) {
  return domains.defaults.get(scope) ?? 'general';
}

// The text of a regular file of at most `maxBytes` bytes (workdir's reader: never a link, never a
// wait on a FIFO), or null when it cannot be read.
function readText(file, maxBytes) {
  try {
    return readRegular(file, null, { maxBytes })?.toString('utf8') ?? null;
  } catch {
    return null;
  }
}

// Reads the two private inputs. Names the first one that cannot be used.
export function readLabelInputs({ domainsFile, personaFile }) {
  const d = readText(domainsFile, MAX_DOMAINS_BYTES);
  if (d === null) return { problem: 'domainsFile' };
  const parsed = parseDomains(d);
  if (parsed.problem) return { problem: `domainsFile: ${parsed.problem}` };
  // A persona over the limit has more than MAX_PERSONA_CHARS characters, so a few extra bytes are enough to tell.
  const p = readText(personaFile, 4 * MAX_PERSONA_CHARS + 4096);
  const persona = p === null ? '' : p.trim();
  if (!persona || persona.length > MAX_PERSONA_CHARS) return { problem: 'personaFile' };
  return { domains: parsed.value, persona };
}

// The file name that an index line links (TAG_LINE_RE), or null when the line is not an index line.
export function linkedFile(line) {
  return TAG_LINE_RE.exec(line)?.groups.file ?? null;
}

// The tag of an index line comes only from the note it links. In a line that links a note of its folder, a run
// of tags at the start of the hook (HOOK_START_RE) is removed with the white space or format characters around
// it, then the note's own tag is inserted: work and personal get one, general and unlabeled notes none. A hook
// that gets a tag also loses the white space or format characters it starts with, and a line that gets a tag or
// loses a run has ` — ` between the link and the hook, so tagging a tagged line gives the same line. The rest of
// the line keeps its text exactly; a general or unlabeled line without a run is returned as it is.
export function tagLine(line, label) {
  const m = TAG_LINE_RE.exec(line);
  if (!m) return line;
  const hook = line.slice(m[0].length);
  const [start, run] = HOOK_START_RE.exec(hook);
  const tag = label === 'work' || label === 'personal' ? `[${label}] ` : '';
  if (!tag && !run) return line;
  return `${m.groups.link} — ${tag}${hook.slice(start.length)}`;
}

// Tags every index line by the label of the note it links in `dir`. A note that cannot be read (missing, a link,
// not a regular file such as a FIFO, or over MAX_NOTE_BYTES) counts as unlabeled, as a note without a label does
// in the memory API: its line gets no tag, and a run of tags written there is removed.
export function tagIndexLines(lines, dir) {
  return readIndexEntries(lines, dir).map(entry => entry.line);
}

// tagIndexLines, with the `metadata.type` of each linked note read in the same pass (by parseNote's rules):
// `{ line, type }`. The type is null for a line that is not an index line, a note that cannot be read and a
// note without one.
export function readIndexEntries(lines, dir) {
  return lines.map(line => {
    const file = linkedFile(line);
    if (file === null) return { line, type: null };
    const note = readText(join(dir, file), MAX_NOTE_BYTES);
    if (note === null) return { line: tagLine(line, null), type: null };
    return { line: tagLine(line, readDomain(note)), type: parseNote(note).type };
  });
}
