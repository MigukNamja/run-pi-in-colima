import { homedir } from "node:os";
import { join } from "node:path";

export const cacheRoot = (home = homedir()) => join(home, ".cache", "run-pi-in-colima");
export const proxyTlsDir = (home) => join(cacheRoot(home), "proxy-tls");
export const egressLogDir = (home) => join(cacheRoot(home), "logs", "egress");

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

export function resolveStoreDir(explicit) {
  return explicit || process.env.RPI_PROXY_STORE_DIR || DEFAULT_STORE_DIR;
}

function isQuotedEnvValue(value) {
  if (value.length < 2) return false;
  const first = value[0];
  return (first === '"' || first === "'") && first === value[value.length - 1];
}

function unquoteEnvValue(value) {
  if (!isQuotedEnvValue(value)) return value;
  return value.slice(1, -1);
}

function parseEnvLine(line) {
  const eq = line.indexOf("=");
  if (eq <= 0) return null;
  const key = line.slice(0, eq).trim();
  if (!key) return null;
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
  return out;
}

export function isLocalUpstream(upstreamUrl) {
  let host = "";
  try {
    host = new URL(upstreamUrl).hostname.toLowerCase();
  } catch {
    throw new ProxyConfigError(`upstream '${upstreamUrl}' is not a valid URL`);
  }
  if (LOCAL_HOSTNAMES.has(host)) return true;
  return /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host);
}

export function assignPorts(providerNames, portBase = DEFAULT_PORT_BASE) {
  const sorted = [...providerNames].sort();
  const ports = {};
  sorted.forEach((name, i) => {
    ports[name] = portBase + i;
  });
  return ports;
}

export const EGRESS_ALIAS = "egressproxy";
export const EGRESS_PORT = 3128;
