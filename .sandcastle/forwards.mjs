import assert from "node:assert";
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, statSync } from "node:fs";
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
  assert(arguments.length === 1, `the name shape check takes exactly the name (got ${arguments.length} arguments)`);
  assert(NAME_SHAPE_RE instanceof RegExp, "the name shape is a pattern");
  if (typeof name !== "string" || !NAME_SHAPE_RE.test(name)) {
    throw new ProxyConfigError(
      `the declared forward list carries an unparsable name (${JSON.stringify(name)}) — each declared name is a NAME-shaped env identifier; fix the name or remove it`,
    );
  }
}

function assertForwardNameDeletable(name) {
  assert(arguments.length === 1, "the deletable check takes exactly the name");
  if (AMBIENT_DENYLIST.has(name)) {
    throw new ProxyConfigError(
      `the declared forward list carries ${name} — a process-critical name the runner refuses to delete from its own environment or forward; remove it from the declared list`,
    );
  }
  assert(typeof name === "string", `a deletable name reaches the caller as a string (got ${typeof name})`);
}

function declaredForwardList(declared) {
  assert(typeof declared?.[Symbol.iterator] === "function", "the declared forward list arrives as an iterable");
  const declaredList = [];
  for (const name of declared) {
    assertForwardNameShape(name);
    assertForwardNameDeletable(name);
    declaredList.push(name);
  }
  assert(declaredList.every((name) => NAME_SHAPE_RE.test(name)), "every surviving declared name is NAME-shaped");
  return declaredList;
}

function adoptSuppliedForward(name, forwards, excluded, forwarded) {
  assert(typeof forwards === "object" && forwards !== null, `the supplied forwards for ${name} arrive as an object (got ${typeof forwards})`);
  if (!Object.hasOwn(forwards, name) || excluded.has(name)) return;
  if (!forwards[name]) {
    throw new ProxyConfigError(
      `${name} is declared and supplied with an empty value — fill ${name}=value in the store's forwards.env, or remove the name from it`,
    );
  }
  forwarded[name] = forwards[name];
  assert(forwards[name], "an adopted forward carries a non-empty value");
}

export function planEnv({ declared = [], forwards = {}, exclude = [] } = {}) {
  assert(typeof forwards === "object" && forwards !== null, `planEnv needs an object of supplied forwards (got ${typeof forwards})`);
  const declaredList = declaredForwardList(declared);
  const excluded = new Set(exclude);
  const forwarded = {};
  const toDelete = [];
  for (const name of declaredList) {
    adoptSuppliedForward(name, forwards, excluded, forwarded);
    toDelete.push(name);
  }
  const undeclared = Object.keys(forwards).filter((name) => !declaredList.includes(name) && !excluded.has(name));
  assert(Object.keys(forwarded).every((k) => declaredList.includes(k)), "every adopted forward is a declared name");
  return { forwarded, toDelete, undeclared };
}

function readForwardsFile(file) {
  assert(arguments.length === 1, "the forwards reader takes exactly the file path");
  assert(typeof file === "string" && file.length > 0, `the forwards file path is a non-empty string (got ${typeof file})`);
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY);
  } catch (err) {
    if (err.code !== "EACCES" && err.code !== "EPERM") throw err;
    throw new ProxyConfigError(
      `${file} cannot be opened for reading (${err.code}) — a forwards file the proxy cannot read is a mode or an owner problem: chmod 600 ${file} as its owner, or hand the file to the uid running the proxy, then re-run`,
      { cause: err },
    );
  }
  try {
    const mode = fstatSync(fd).mode & 0o777;
    if (mode !== 0o600) {
      throw new ProxyConfigError(`${file} is not 0600 (got ${mode.toString(8)}) — chmod 600 ${file}, then re-run`);
    }
    return parseEnvText(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

function refuseEmptyForwards(file, forwards) {
  assert(typeof forwards === "object" && forwards !== null, `the refusal judges an object of forwards for ${file} (got ${typeof forwards})`);
  for (const [k, v] of Object.entries(forwards)) {
    if (!v) {
      throw new ProxyConfigError(
        `${file}: ${k} carries an empty value — every name left in ${file} must carry one (set ${k}=value there, or delete the ${k}= line)`,
      );
    }
  }
  assert(
    Object.values(forwards).every((v) => v),
    "a surviving forwards map carries no empty value",
  );
}

function deleteExcludedForwards(forwards, exclude) {
  assert(typeof forwards === "object" && forwards !== null, `the deletion target is an object of forwards (got ${typeof forwards})`);
  for (const name of exclude || []) delete forwards[name];
  assert(
    (exclude || []).every((name) => !Object.hasOwn(forwards, name)),
    `no excluded name survives the deletion (excluded: ${(exclude || []).join(", ")})`,
  );
}

function dropOffAllowlistForwards(file, forwards) {
  assert(typeof forwards === "object" && forwards !== null, `the allowlist filter judges an object of forwards for ${file} (got ${typeof forwards})`);
  const allow = new Set(FORWARDABLE_NAMES);
  const dropped = Object.keys(forwards).filter((k) => !allow.has(k));
  for (const k of dropped) delete forwards[k];
  assert(
    Object.keys(forwards).every((k) => allow.has(k)),
    "a surviving forward is on the forwardable allowlist",
  );
  if (dropped.length) {
    process.stderr.write(
      `credential-proxy forwards: dropped ${dropped.join(", ")} from ${file} — not on the forwardable allowlist (${FORWARDABLE_NAMES.join(", ")}). Provider keys belong in provider-keys.env (0600, the per-run sidecar alone holds them); any other forward needs a deliberate allowlist change in .sandcastle/forwards.mjs.\n`,
    );
  }
}

export function loadForwards(opts = {}) {
  assert(typeof opts === "object" && opts !== null, `loadForwards needs an options object (got ${typeof opts})`);
  const storeDir = resolveStoreDir(opts.storeDir, opts.env);
  const file = join(storeDir, "forwards.env");
  if (!existsSync(file)) return {};
  const forwards = readForwardsFile(file);
  deleteExcludedForwards(forwards, opts.exclude);
  dropOffAllowlistForwards(file, forwards);
  refuseEmptyForwards(file, forwards);
  assert(
    Object.values(forwards).every((v) => v),
    "the loaded forwards carry no empty value",
  );
  return forwards;
}

export function checkForwards(opts = {}) {
  assert(typeof opts === "object" && opts !== null, `checkForwards needs an options object (got ${typeof opts})`);
  const storeDir = resolveStoreDir(opts.storeDir);
  const file = join(storeDir, "forwards.env");
  const required = opts.require ?? ["GH_TOKEN"];
  assert(Array.isArray(required), `the required-forward list is an array (got ${typeof required})`);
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
  assert(
    required.every((k) => forwards[k]),
    `a surviving forwards map carries every required forward (required: ${required.join(", ")})`,
  );
  return forwards;
}
