import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { BUCKET_RE, REGION_RE, ROLE_ARN_RE } from './aws-names.mjs';
import { scanText } from './secret-scan.mjs';

export const HOST_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;
const CALENDAR_RE = /^[A-Za-z0-9 *:,./~-]{1,80}$/;
// A model ID: no whitespace or control character, not starting with "-" (it is passed as the
// value of the client's --model option), at most 300 characters. Shared with the driver's --model.
export const MODEL_RE = /^[^\s\u0000-\u001f\u007f-][^\s\u0000-\u001f\u007f]{0,299}$/;

function intIn(value, fallback, min, max) {
  const v = value === undefined ? fallback : value;
  return Number.isInteger(v) && v >= min && v <= max ? v : undefined;
}

function calendar(value) {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && CALENDAR_RE.test(value) && value.trim() !== '' ? value : undefined;
}

const CONSOLIDATE_KEYS = [
  'command', 'model', 'env', 'extract', 'organize', 'maxProjects', 'maxTranscriptBytes', 'maxTurns', 'maxBudgetUsd',
  'timeoutMinutes', 'extractToolFailures', 'agents', 'label',
];
const LABEL_KEYS = [
  'model', 'region', 'endpoint', 'credentials', 'roleArn', 'tokenFile', 'reasoningEffort', 'inputUsdPerMillion',
  'outputUsdPerMillion', 'batchNotes', 'domainsFile', 'personaFile',
];
const REASONING_EFFORTS = ['low', 'medium', 'high'];
const AGENTS_KEYS = ['bucket', 'region', 'roleArn', 'credentials'];

// Whether an unknown key may be printed by name (the driver and setup.sh echo the problem field):
// only a word-shaped key (a misspelling is a word), and not one that the secret scan flags, such
// as a letters-only access key ID. Anything else, for example a token pasted where a key should
// be, is reported only as "(an unknown key)".
const WORD_KEY_RE = /^[A-Za-z][A-Za-z_-]{0,31}$/;
function echoable(key) {
  return WORD_KEY_RE.test(key) && scanText(key).length === 0;
}

// The optional `agents` part of the consolidation block: where an Organize run with `--agents` finds
// the agent scopes (the memory API's bucket) and which credentials it takes. `{ value, problem }`,
// the problem named `agents.<field>`.
function parseAgents(block) {
  if (block === undefined || block === null) return { value: null, problem: null };
  const bad = (field) => ({ value: null, problem: field === null ? 'agents' : `agents.${field}` });
  if (typeof block !== 'object' || Array.isArray(block)) return bad(null);
  const unknown = Object.keys(block).find((key) => !AGENTS_KEYS.includes(key));
  if (unknown !== undefined) return bad(echoable(unknown) ? unknown : '(an unknown key)');
  if (typeof block.bucket !== 'string' || !BUCKET_RE.test(block.bucket)) return bad('bucket');
  if (typeof block.region !== 'string' || !REGION_RE.test(block.region)) return bad('region');
  const roleArn = block.roleArn ?? null;
  if (roleArn !== null && (typeof roleArn !== 'string' || !ROLE_ARN_RE.test(roleArn))) return bad('roleArn');
  const credentials = credentialSource(block.credentials);
  if (credentials === undefined) return bad('credentials');
  return { value: { bucket: block.bucket, region: block.region, roleArn, credentials }, problem: null };
}

// An https URL without user, password, query or hash, as stored: no trailing "/", so that
// `<endpoint>/responses` never holds "//". Undefined when the value is not one.
function httpsEndpoint(value) {
  if (typeof value !== 'string' || CONTROL_RE.test(value)) return undefined;
  let url;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== ''
    || value.includes('?') || value.includes('#')) return undefined;
  return value.replace(/\/+$/, '');
}

const absolutePath = (value) => (typeof value === 'string' && isAbsolute(value) && !CONTROL_RE.test(value) ? value : undefined);
const priceUsd = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1000 ? value : undefined);

// The optional `label` part of the consolidation block: the model that gives every note its label
// (`metadata.domain`) through an OpenAI-compatible Responses endpoint. `{ value, problem }`, the
// problem named `label.<field>`.
function parseLabel(block) {
  if (block === undefined || block === null) return { value: null, problem: null };
  const bad = (field) => ({ value: null, problem: field === null ? 'label' : `label.${field}` });
  if (typeof block !== 'object' || Array.isArray(block)) return bad(null);
  const unknown = Object.keys(block).find((key) => !LABEL_KEYS.includes(key));
  if (unknown !== undefined) return bad(echoable(unknown) ? unknown : '(an unknown key)');
  if (typeof block.model !== 'string' || !MODEL_RE.test(block.model)) return bad('model');
  if (typeof block.region !== 'string' || !REGION_RE.test(block.region)) return bad('region');
  const endpoint = block.endpoint === undefined
    ? `https://bedrock-mantle.${block.region}.api.aws/openai/v1`
    : httpsEndpoint(block.endpoint);
  if (endpoint === undefined) return bad('endpoint');
  const roleArn = block.roleArn ?? null;
  if (roleArn !== null && (typeof roleArn !== 'string' || !ROLE_ARN_RE.test(roleArn))) return bad('roleArn');
  let credentials = credentialSource(block.credentials);
  if (credentials === undefined) return bad('credentials');
  const tokenFile = block.tokenFile ?? null;
  if (tokenFile !== null) {
    // A token read from a file replaces AWS credentials: giving both is a conflict, not a fallback.
    if (absolutePath(tokenFile) === undefined || block.credentials !== undefined || roleArn !== null) return bad('tokenFile');
    credentials = null;
  }
  const reasoningEffort = block.reasoningEffort ?? 'low';
  if (!REASONING_EFFORTS.includes(reasoningEffort)) return bad('reasoningEffort');
  const inputUsdPerMillion = priceUsd(block.inputUsdPerMillion);
  if (inputUsdPerMillion === undefined) return bad('inputUsdPerMillion');
  const outputUsdPerMillion = priceUsd(block.outputUsdPerMillion);
  if (outputUsdPerMillion === undefined) return bad('outputUsdPerMillion');
  const batchNotes = intIn(block.batchNotes, 19, 1, 50);
  if (batchNotes === undefined) return bad('batchNotes');
  const domainsFile = block.domainsFile ?? null;
  if (domainsFile !== null && absolutePath(domainsFile) === undefined) return bad('domainsFile');
  const personaFile = block.personaFile ?? null;
  if (personaFile !== null && absolutePath(personaFile) === undefined) return bad('personaFile');
  return {
    value: {
      model: block.model, region: block.region, endpoint, credentials, roleArn, tokenFile, reasoningEffort,
      inputUsdPerMillion, outputUsdPerMillion, batchNotes, domainsFile, personaFile,
    },
    problem: null,
  };
}

// The optional consolidation block: `{ value, problem }`. An absent block gives no value and no
// problem. A present block that is not valid gives no value (consolidation stays off; it never
// disables the rest of the config) and, as `problem`, the name of the first field that failed
// (`consolidate` when the block is not an object), so that the driver and setup can say so.
function parseConsolidate(block) {
  if (block === undefined || block === null) return { value: null, problem: null };
  const bad = (problem) => ({ value: null, problem });
  if (typeof block !== 'object' || Array.isArray(block)) return bad('consolidate');
  // A key the block does not know (a misspelt one such as `organise`) makes it invalid: ignoring
  // it would silently drop the setting it was meant to be.
  const unknown = Object.keys(block).find((key) => !CONSOLIDATE_KEYS.includes(key));
  if (unknown !== undefined) return bad(echoable(unknown) ? unknown : '(an unknown key)');
  const { command, model } = block;
  if (typeof command !== 'string' || !isAbsolute(command) || CONTROL_RE.test(command)) return bad('command');
  if (typeof model !== 'string' || !MODEL_RE.test(model)) return bad('model');
  const env = block.env ?? {};
  if (env === null || typeof env !== 'object' || Array.isArray(env)) return bad('env');
  for (const [k, v] of Object.entries(env)) {
    if (!ENV_NAME_RE.test(k) || typeof v !== 'string' || CONTROL_RE.test(v)) return bad('env');
  }
  const budget = block.maxBudgetUsd ?? 5;
  const fields = {
    extract: calendar(block.extract),
    organize: calendar(block.organize),
    maxProjects: intIn(block.maxProjects, 5, 1, 50),
    maxTranscriptBytes: intIn(block.maxTranscriptBytes, 200000, 10000, 2000000),
    maxTurns: intIn(block.maxTurns, 200, 1, 1000),
    timeoutMinutes: intIn(block.timeoutMinutes, 30, 1, 240),
    maxBudgetUsd: typeof budget === 'number' && budget > 0 && budget <= 100 ? budget : undefined,
  };
  for (const [name, value] of Object.entries(fields)) if (value === undefined) return bad(name);
  const extractToolFailures = block.extractToolFailures ?? true;
  if (typeof extractToolFailures !== 'boolean') return bad('extractToolFailures');
  const agents = parseAgents(block.agents);
  if (agents.problem !== null) return bad(agents.problem);
  const label = parseLabel(block.label);
  if (label.problem !== null) return bad(label.problem);
  const { extract, organize, maxProjects, maxTranscriptBytes, maxTurns, maxBudgetUsd, timeoutMinutes } = fields;
  return {
    value: {
      command, model, env: { ...env }, extract, organize, maxProjects, maxTranscriptBytes, maxTurns,
      maxBudgetUsd, timeoutMinutes, extractToolFailures, agents: agents.value, label: label.value,
    },
    problem: null,
  };
}

// Where a job takes its AWS credentials from: the instance's metadata service (default) or, inside a
// GitHub Actions job, the environment. Never both, never a fallback from one to the other.
const CREDENTIAL_SOURCES = ['instance', 'environment'];
const credentialSource = (value) => (value === undefined ? 'instance' : CREDENTIAL_SOURCES.includes(value) ? value : undefined);

const BRIDGE_KEYS = ['bucket', 'region', 'up', 'down', 'agentsRepoDir', 'agentsRepoUrl', 'roleArn', 'credentials'];

// True when one folder is the other, inside it or around it. Both get a trailing separator, so
// `/a/notes-agents` is not taken to be inside `/a/notes`.
function overlaps(a, b) {
  const x = resolve(a) + (resolve(a).endsWith(sep) ? '' : sep);
  const y = resolve(b) + (resolve(b).endsWith(sep) ? '' : sep);
  return x.startsWith(y) || y.startsWith(x);
}

// The optional bridge block, with the same contract as parseConsolidate: `{ value, problem }`.
function parseBridge(block, repoDir) {
  if (block === undefined || block === null) return { value: null, problem: null };
  const bad = (problem) => ({ value: null, problem });
  if (typeof block !== 'object' || Array.isArray(block)) return bad('bridge');
  const unknown = Object.keys(block).find((key) => !BRIDGE_KEYS.includes(key));
  if (unknown !== undefined) return bad(echoable(unknown) ? unknown : '(an unknown key)');
  if (block.up === undefined && block.down === undefined && block.agentsRepoDir === undefined) return bad('bridge');
  const up = block.up === undefined ? false : block.up;
  const down = block.down === undefined ? false : block.down;
  if (typeof up !== 'boolean') return bad('up');
  if (typeof down !== 'boolean') return bad('down');
  const needsBucket = up || down;
  const bucket = block.bucket ?? null;
  if (bucket === null ? needsBucket : typeof bucket !== 'string' || !BUCKET_RE.test(bucket)) return bad('bucket');
  const region = block.region ?? null;
  if (region === null ? needsBucket : typeof region !== 'string' || !REGION_RE.test(region)) return bad('region');
  const dir = block.agentsRepoDir ?? null;
  if (dir === null ? down : typeof dir !== 'string' || !isAbsolute(dir) || CONTROL_RE.test(dir) || overlaps(dir, repoDir)) {
    return bad('agentsRepoDir');
  }
  const url = block.agentsRepoUrl ?? null;
  // Passed to Git as an argument: no leading dash, whitespace or control character.
  if (url !== null && (typeof url !== 'string' || !MODEL_RE.test(url))) return bad('agentsRepoUrl');
  const roleArn = block.roleArn ?? null;
  if (roleArn !== null && (typeof roleArn !== 'string' || !ROLE_ARN_RE.test(roleArn))) return bad('roleArn');
  const credentials = credentialSource(block.credentials);
  if (credentials === undefined) return bad('credentials');
  return { value: { bucket, region, up, down, agentsRepoDir: dir, agentsRepoUrl: url, roleArn, credentials }, problem: null };
}

const CANARY_KEYS = ['stage', 'region', 'schedule', 'roleArn', 'credentials'];
const STAGE_RE = /^[a-z0-9-]{1,32}$/;

// The optional canary block, with the same contract as parseConsolidate: `{ value, problem }`.
function parseCanary(block) {
  if (block === undefined || block === null) return { value: null, problem: null };
  const bad = (problem) => ({ value: null, problem });
  if (typeof block !== 'object' || Array.isArray(block)) return bad('canary');
  const unknown = Object.keys(block).find((key) => !CANARY_KEYS.includes(key));
  if (unknown !== undefined) return bad(echoable(unknown) ? unknown : '(an unknown key)');
  if (typeof block.stage !== 'string' || !STAGE_RE.test(block.stage)) return bad('stage');
  if (typeof block.region !== 'string' || !REGION_RE.test(block.region)) return bad('region');
  const schedule = calendar(block.schedule);
  if (schedule === undefined) return bad('schedule');
  const roleArn = block.roleArn ?? null;
  if (roleArn !== null && (typeof roleArn !== 'string' || !ROLE_ARN_RE.test(roleArn))) return bad('roleArn');
  const credentials = credentialSource(block.credentials);
  if (credentials === undefined) return bad('credentials');
  return { value: { stage: block.stage, region: block.region, schedule, roleArn, credentials }, problem: null };
}

// The configuration file: AGENT_MEMORY_CONFIG, or ~/.config/agent-memory/config.json.
export function configPath(env = process.env) {
  return env.AGENT_MEMORY_CONFIG || join(env.HOME, '.config/agent-memory/config.json');
}

// Returns the validated config, or null when the feature is not enabled or the file is unusable.
export function loadConfig(env = process.env) {
  try {
    const home = env.HOME;
    const file = configPath(env);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (raw === null || typeof raw !== 'object' || raw.enabled !== true) return null;
    if (typeof raw.host !== 'string' || !HOST_RE.test(raw.host)) return null;
    if (typeof raw.repoDir !== 'string' || !isAbsolute(raw.repoDir)) return null;
    const stateDir = raw.stateDir ?? join(home, '.local/state/agent-memory');
    const claudeDir = raw.claudeDir ?? join(home, '.claude');
    // Codex keeps its sessions under $CODEX_HOME (default ~/.codex). A timer does not get the shell's
    // CODEX_HOME, so `codexDir` in the file fixes it for every run; a relative CODEX_HOME is ignored.
    // Only Extract and the report's Extract backlog read it: a `codexDir` that is not an absolute
    // path is null (no Codex sessions are read, and Extract says so) instead of turning the whole
    // configuration off.
    const codexHome = typeof env.CODEX_HOME === 'string' && isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : null;
    const codexDirRaw = raw.codexDir ?? codexHome ?? join(home, '.codex');
    const codexDir = typeof codexDirRaw === 'string' && isAbsolute(codexDirRaw) && !CONTROL_RE.test(codexDirRaw) ? codexDirRaw : null;
    if (typeof stateDir !== 'string' || !isAbsolute(stateDir)) return null;
    if (typeof claudeDir !== 'string' || !isAbsolute(claudeDir)) return null;
    const repoUrl = typeof raw.repoUrl === 'string' && raw.repoUrl ? raw.repoUrl : null;
    const stale = raw.staleAfterSeconds ?? 600;
    if (!Number.isFinite(stale) || stale <= 0) return null;
    const consolidate = parseConsolidate(raw.consolidate);
    const bridge = parseBridge(raw.bridge, raw.repoDir);
    const canary = parseCanary(raw.canary);
    return {
      host: raw.host, repoDir: raw.repoDir, repoUrl, stateDir, claudeDir, codexDir, staleAfterSeconds: stale,
      consolidate: consolidate.value, consolidateProblem: consolidate.problem,
      bridge: bridge.value, bridgeProblem: bridge.problem,
      canary: canary.value, canaryProblem: canary.problem,
    };
  } catch {
    return null;
  }
}
