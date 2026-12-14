import assert from "node:assert";
import { homedir } from "node:os";
import { join } from "node:path";

export const cacheRoot = (home = homedir()) => {
  assert(typeof home === "string" && home.length > 0, `the cache root hangs off a non-empty home directory (got ${JSON.stringify(home)})`);
  const root = join(home, ".cache", "run-pi-in-colima");
  assert(root.startsWith(home), `the cache root is a ${JSON.stringify(root)} built under the ${JSON.stringify(home)} it hangs off`);
  assert(root.endsWith(join(".cache", "run-pi-in-colima")), `the cache root keeps its ${JSON.stringify(join(".cache", "run-pi-in-colima"))} path segments (built ${JSON.stringify(root)})`);
  return root;
};
export const proxyTlsDir = (home) => {
  const dir = join(cacheRoot(home), "proxy-tls");
  assert(dir.startsWith(cacheRoot(home)), `the proxy TLS dir stays under the cache root (got ${dir}, under home ${home}) — pass a home directory to proxyTlsDir, or none for the running user's`);
  assert(dir.endsWith("proxy-tls"), "the proxy TLS dir keeps its proxy-tls segment — the sidecar's CA material is created under it; the segment is set in proxyTlsDir, not at a call site");
  return dir;
};
export const egressLogDir = (home) => {
  const dir = join(cacheRoot(home), "logs", "egress");
  assert(dir.startsWith(cacheRoot(home)), `the egress log dir stays under the cache root (got ${dir}, under home ${home}) — pass a home directory to egressLogDir, or none for the running user's`);
  assert(dir.endsWith(join("logs", "egress")), "the egress log dir keeps its logs/egress segments — the egress sidecar bind-mounts it; the segments are set in egressLogDir, not at a call site");
  return dir;
};

export const PROXY_LABEL = "runpi.credproxy";
export const PROXY_LABEL_STAGE = "stage1";
export const PROXY_LABEL_START = "runpi.credproxy-start";
export const NETWORK_ALIAS = "llmproxy";
export const GH_RW_ALIAS = "ghrwproxy";
export const GH_RW_ENV_FILE = "github-rw.env";
export const GH_RW_TOKEN_NAME = "GH_READWRITE_TOKEN";
export const GH_RW_CA_SANDBOX_PATH = "/home/agent/.rpi-ghrw/ca.crt";
export const OBSIDIAN_ALIAS = "obsidianproxy";
export const OBSIDIAN_ENV_FILE = "obsidian.env";
export const OBSIDIAN_KEY_NAME = "OBSIDIAN_API_KEY";
export const KEYLESS_SENTINEL = "no key required";
export const HAPROXY_IMAGE = "haproxy:3.4-alpine";
export const HAPROXY_MIN_VERSION = "2.5";
export const DEFAULT_STORE_DIR = join(homedir(), ".sandcastle-secrets");
export const DEFAULT_PORT_BASE = 8081;
export const REAP_MIN_AGE_MS = 15 * 60_000;
export const STATE_PROBE_FMT = "{{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} err={{.State.Error}}";
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "host.docker.internal"]);

export class ProxyConfigError extends Error {}

export function resolveStoreDir(explicit, env = process.env) {
  assert(explicit === undefined || (typeof explicit === "string" && explicit.length > 0), `an explicit store dir is a non-empty string or absent (got ${JSON.stringify(explicit)})`);
  assert(typeof env === "object" && env !== null, `the store dir resolves against ${typeof env}, and the caller hands it an environment object`);
  const dir = explicit || env.RPI_PROXY_STORE_DIR || DEFAULT_STORE_DIR;
  assert(dir.length > 0, `the resolved store dir is never empty (explicit ${JSON.stringify(explicit)}, RPI_PROXY_STORE_DIR ${JSON.stringify(env.RPI_PROXY_STORE_DIR)}, default ${JSON.stringify(DEFAULT_STORE_DIR)})`);
  return dir;
}

function isQuotedEnvValue(value) {
  assert(typeof value === "string", "the env candidate arrives as a string — unquoteEnvValue passes it the trimmed right-hand side of a KEY=VALUE line");
  if (value.length < 2) return false;
  const first = value[0];
  const quoted = (first === '"' || first === "'") && first === value[value.length - 1];
  assert(!quoted || value.slice(1, -1) !== value, `a quoted env value is judged on more than its own wrap (${JSON.stringify(value)} unwraps to ${JSON.stringify(value.slice(1, -1))})`);
  return quoted;
}

function unquoteEnvValue(value) {
  assert(typeof value === "string", "the env value candidate arrives as a string — parseEnvLine passes it the trimmed right-hand side of a KEY=VALUE line");
  const unquoted = isQuotedEnvValue(value) ? value.slice(1, -1) : value;
  assert(!isQuotedEnvValue(value) || unquoted === value.slice(1, -1), `a quoted env value loses exactly its wrapping quotes (got ${JSON.stringify(value)}, stripped to ${JSON.stringify(unquoted)}) — pass the value with its quotes still on, stripping them is this function's job`);
  assert(isQuotedEnvValue(value) || unquoted === value, `an unquoted env value passes through untouched (got ${JSON.stringify(value)}, returned ${JSON.stringify(unquoted)}) — a value with no matching quotes around it comes back as it went in, so re-read the env file's line`);
  return unquoted;
}

function parseEnvLine(line) {
  assert(typeof line === "string", "the config line arrives as a string — parseEnvText passes it one trimmed line of the env file's text");
  const eq = line.indexOf("=");
  if (eq <= 0) return null;
  const key = line.slice(0, eq).trim();
  if (!key) return null;
  assert(key.length > 0, `a parsed env line carries a non-empty key (parsed ${JSON.stringify(key)} out of ${JSON.stringify(line)})`);
  assert(!key.includes("="), `a parsed env key carries no embedded equals sign (key ${JSON.stringify(key)} read out of ${JSON.stringify(line)})`);
  return { key, value: unquoteEnvValue(line.slice(eq + 1).trim()) };
}

export function parseEnvText(text) {
  const out = {};
  for (const rawLine of String(text ?? "").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const entry = parseEnvLine(line);
    if (entry) out[entry.key] = entry.value;
  }
  assert(Object.keys(out).every((k) => k.length > 0), "no parsed env key is empty — every line parseEnvText kept carried text before its equals sign, so re-read the env file's text");
  assert(Object.keys(out).every((k) => !k.startsWith("#")), "no parsed env key survives from a comment line — a line whose first character is # is skipped before parsing, so check that skip if one lands here");
  return out;
}

export function isLocalUpstream(upstreamUrl) {
  let host = "";
  try {
    host = new URL(upstreamUrl).hostname.toLowerCase();
  } catch {
    throw new ProxyConfigError(`upstream '${upstreamUrl}' is not a valid URL`);
  }
  const named = LOCAL_HOSTNAMES.has(host);
  const privateRange = /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host);
  assert(!(named && privateRange), `a host is never both a named loopback host and a private-range address (named=${named}, privateRange=${privateRange}, host '${host}') — the two lists are disjoint as written, so if this fires LOCAL_HOSTNAMES or the range regexes above changed`);
  assert(!privateRange || /^\d+\.\d+\.\d+\.\d+$/.test(host), `a private-range verdict only comes from a dotted-quad host (privateRange=${privateRange}, host '${host}') — the range test reads the hostname this function parsed, so check the range regexes above if it fires`);
  return named || privateRange;
}

export function assignPorts(providerNames, portBase = DEFAULT_PORT_BASE) {
  assert(Array.isArray(providerNames), `the port assignment walks the provider names as an array (got ${typeof providerNames}: ${JSON.stringify(providerNames)}) — pass Object.keys(providers), the shape deriveStoreFromModels passes`);
  const sorted = [...providerNames].sort();
  const ports = {};
  sorted.forEach((name, i) => {
    ports[name] = portBase + i;
  });
  assert(Object.keys(ports).length === new Set(providerNames).size, `every provider gets exactly one port (provider names ${JSON.stringify(providerNames)}) — pass each provider name once, or the ports map holds fewer entries than the store declares providers`);
  return ports;
}

export const EGRESS_ALIAS = "egressproxy";
export const EGRESS_PORT = 3128;
