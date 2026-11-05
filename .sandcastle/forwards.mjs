import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_STORE_DIR, ProxyConfigError, parseEnvText } from "./proxylifecycle.mjs";

export const FORWARDABLE_NAMES = ["GH_TOKEN", "TAILSCALE_AUTHKEY", "OBSIDIAN_API_KEY"];

const AMBIENT_DENYLIST = new Set([
  "PATH", "HOME", "SHELL", "USER", "LOGNAME", "PWD", "OLDPWD", "SHLVL",
  "TMPDIR", "TERM", "COLORTERM", "LANG", "LC_ALL",
  "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT",
  "PI_CODING_AGENT",
]);
const NAME_SHAPE_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function planEnv({ declared = [], forwards = {}, exclude = [] } = {}) {
  const excluded = new Set(exclude);
  const declaredList = [];
  for (const name of declared) {
    if (typeof name !== "string" || !NAME_SHAPE_RE.test(name)) {
      throw new ProxyConfigError(
        `.sandcastle/.env declares an unparsable name (${JSON.stringify(name)}) — each manifest line is NAME= with an empty value in proxy mode; fix the line or remove it`,
      );
    }
    if (AMBIENT_DENYLIST.has(name)) {
      throw new ProxyConfigError(
        `.sandcastle/.env declares ${name} — a process-critical name the runner refuses to delete from its own environment or forward; remove the line from the manifest`,
      );
    }
    declaredList.push(name);
  }
  const forwarded = {};
  const toDelete = [];
  for (const name of declaredList) {
    if (Object.hasOwn(forwards, name) && !excluded.has(name)) {
      if (!forwards[name]) {
        throw new ProxyConfigError(
          `${name} is declared and supplied with an empty value — fill ${name}=value in the store's forwards.env, or remove the name from both it and .sandcastle/.env`,
        );
      }
      forwarded[name] = forwards[name];
    }
    toDelete.push(name);
  }
  const undeclared = Object.keys(forwards).filter((name) => !declaredList.includes(name) && !excluded.has(name));
  return { forwarded, toDelete, undeclared };
}

export function loadForwards(opts = {}) {
  const storeDir = opts.storeDir || process.env.RPI_PROXY_STORE_DIR || DEFAULT_STORE_DIR;
  const file = join(storeDir, "forwards.env");
  if (!existsSync(file)) return {};
  const mode = statSync(file).mode & 0o777;
  if (mode !== 0o600) {
    throw new ProxyConfigError(`${file} is not 0600 (got ${mode.toString(8)}) — chmod 600 ${file}, then re-run`);
  }
  const forwards = parseEnvText(readFileSync(file, "utf8"));
  for (const [k, v] of Object.entries(forwards)) {
    if (!v) {
      throw new ProxyConfigError(
        `${file}: ${k} has an empty value — a declared forward must carry its value in ${file} (add ${k}=value there, or remove the ${k}= line from it and from .sandcastle/.env)`,
      );
    }
  }
  for (const name of opts.exclude || []) delete forwards[name];
  const allow = new Set(FORWARDABLE_NAMES);
  const dropped = [];
  for (const k of Object.keys(forwards)) {
    if (!allow.has(k)) {
      dropped.push(k);
      delete forwards[k];
    }
  }
  if (dropped.length) {
    process.stderr.write(
      `credential-proxy forwards: dropped ${dropped.join(", ")} from ${file} — not on the forwardable allowlist (${FORWARDABLE_NAMES.join(", ")}). Provider keys belong in provider-keys.env (0600, the per-run sidecar alone holds them); any other forward needs a deliberate allowlist change in .sandcastle/forwards.mjs.\n`,
    );
  }
  return forwards;
}

export function checkForwards(opts = {}) {
  const storeDir = opts.storeDir || process.env.RPI_PROXY_STORE_DIR || DEFAULT_STORE_DIR;
  const file = join(storeDir, "forwards.env");
  const required = opts.require ?? ["GH_TOKEN"];
  if (!existsSync(file)) {
    throw new ProxyConfigError(
      `no forwards file at ${file} — create it 0600 with NAME=value lines for the names you forward (required here: ${required.join(", ")}); bin/bootstrap-store.sh writes it as part of the store bootstrap`,
    );
  }
  const mode = statSync(file).mode & 0o777;
  if (mode !== 0o600) {
    throw new ProxyConfigError(`${file} is not 0600 (got ${mode.toString(8)}) — chmod 600 ${file}, then re-run`);
  }
  const forwards = parseEnvText(readFileSync(file, "utf8"));
  const allow = new Set(FORWARDABLE_NAMES);
  const offList = Object.keys(forwards).filter((k) => !allow.has(k));
  if (offList.length) {
    throw new ProxyConfigError(
      `${file}: ${offList.join(", ")} not on the forwardable allowlist (${FORWARDABLE_NAMES.join(", ")}) — provider keys belong in provider-keys.env (the per-run sidecar alone holds them); any other forward needs a deliberate allowlist change in .sandcastle/forwards.mjs`,
    );
  }
  const empty = Object.keys(forwards).filter((k) => !forwards[k]);
  if (empty.length) {
    throw new ProxyConfigError(
      `${file}: ${empty.join(", ")} carry an empty value — a forward must carry its value (add NAME=value, or remove the line)`,
    );
  }
  const missing = required.filter((k) => !forwards[k]);
  if (missing.length) {
    throw new ProxyConfigError(`${file} is missing the required forward(s): ${missing.join(", ")} — add NAME=value to ${file} (0600), then re-run`);
  }
  return forwards;
}
