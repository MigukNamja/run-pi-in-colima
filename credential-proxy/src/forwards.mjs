import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ProxyConfigError, parseEnvText, resolveStoreDir } from "./proxylifecycle/proxylifecycle-shared.mjs";

export const FORWARDABLE_NAMES = ["GH_TOKEN", "OBSIDIAN_API_KEY"];

export const RETIRED_NAMES = ["TAILSCALE_AUTHKEY"];

const AMBIENT_DENYLIST = new Set([
  "PATH", "HOME", "SHELL", "USER", "LOGNAME", "PWD", "OLDPWD", "SHLVL",
  "TMPDIR", "TERM", "COLORTERM", "LANG", "LC_ALL",
  "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT",
  "PI_CODING_AGENT",
]);
const NAME_SHAPE_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertForwardNameShape(name) {
  if (typeof name !== "string" || !NAME_SHAPE_RE.test(name)) {
    throw new ProxyConfigError(
      `the declared forward list carries an unparsable name (${JSON.stringify(name)}) — each declared name is a NAME-shaped env identifier; fix the name or remove it`,
    );
  }
}

function assertForwardNameDeletable(name) {
  if (AMBIENT_DENYLIST.has(name)) {
    throw new ProxyConfigError(
      `the declared forward list carries ${name} — a process-critical name the runner refuses to delete from its own environment or forward; remove it from the declared list`,
    );
  }
}

function declaredForwardList(declared) {
  const declaredList = [];
  for (const name of declared) {
    assertForwardNameShape(name);
    assertForwardNameDeletable(name);
    declaredList.push(name);
  }
  return declaredList;
}

function adoptSuppliedForward(name, forwards, excluded, forwarded) {
  if (!Object.hasOwn(forwards, name) || excluded.has(name)) return;
  if (!forwards[name]) {
    throw new ProxyConfigError(
      `${name} is declared and supplied with an empty value — fill ${name}=value in the store's forwards.env, or remove the name from it`,
    );
  }
  forwarded[name] = forwards[name];
}

export function planEnv({ declared = [], forwards = {}, exclude = [] } = {}) {
  const declaredList = declaredForwardList(declared);
  const excluded = new Set(exclude);
  const forwarded = {};
  const toDelete = [];
  for (const name of declaredList) {
    adoptSuppliedForward(name, forwards, excluded, forwarded);
    toDelete.push(name);
  }
  const undeclared = Object.keys(forwards).filter((name) => !declaredList.includes(name) && !excluded.has(name));
  return { forwarded, toDelete, undeclared };
}

function readForwardsFile(file) {
  const mode = statSync(file).mode & 0o777;
  if (mode !== 0o600) {
    throw new ProxyConfigError(`${file} is not 0600 (got ${mode.toString(8)}) — chmod 600 ${file}, then re-run`);
  }
  return parseEnvText(readFileSync(file, "utf8"));
}

function refuseEmptyForwards(file, forwards) {
  for (const [k, v] of Object.entries(forwards)) {
    if (!v) {
      throw new ProxyConfigError(
        `${file}: ${k} has an empty value — a declared forward must carry its value in ${file} (add ${k}=value there, or remove the ${k}= line)`,
      );
    }
  }
}

function deleteExcludedForwards(forwards, exclude) {
  for (const name of exclude || []) delete forwards[name];
}

function dropOffAllowlistForwards(file, forwards) {
  const allow = new Set(FORWARDABLE_NAMES);
  const dropped = Object.keys(forwards).filter((k) => !allow.has(k));
  for (const k of dropped) delete forwards[k];
  if (dropped.length) {
    process.stderr.write(
      `credential-proxy forwards: dropped ${dropped.join(", ")} from ${file} — not on the forwardable allowlist (${FORWARDABLE_NAMES.join(", ")}). Provider keys belong in provider-keys.env (0600, the per-run sidecar alone holds them); any other forward needs a deliberate allowlist change in .sandcastle/forwards.mjs.\n`,
    );
  }
}

export function loadForwards(opts = {}) {
  const storeDir = resolveStoreDir(opts.storeDir);
  const file = join(storeDir, "forwards.env");
  if (!existsSync(file)) return {};
  const forwards = readForwardsFile(file);
  deleteExcludedForwards(forwards, opts.exclude);
  dropOffAllowlistForwards(file, forwards);
  refuseEmptyForwards(file, forwards);
  return forwards;
}

export function checkForwards(opts = {}) {
  const storeDir = resolveStoreDir(opts.storeDir);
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
  const retired = offList.filter((k) => RETIRED_NAMES.includes(k));
  if (retired.length) {
    const names = retired.join(", ");
    throw new ProxyConfigError(
      `${names} is a retired forward (the sandbox no longer joins the tailnet) — delete the ${names}= line from ${file}, then re-run`,
    );
  }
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
