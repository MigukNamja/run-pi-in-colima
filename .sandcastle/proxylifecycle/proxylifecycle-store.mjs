import assert from "node:assert";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { GH_RW_ENV_FILE, GH_RW_TOKEN_NAME, ProxyConfigError, parseEnvText, resolveStoreDir } from "./proxylifecycle-shared.mjs";

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function parseStoreJson(file) {
  assert(typeof file === "string" && file.length > 0, `the store path is a non-empty string (got ${JSON.stringify(file)})`);
  try {
    const doc = JSON.parse(readFileSync(join(resolveStoreDir(dirname(file)), basename(file)), "utf8"));
    assert(doc !== undefined, `a surviving store document is a parsed value (got ${typeof doc} from ${file})`);
    return doc;
  } catch (e) {
    throw new ProxyConfigError(`${file} is not valid JSON (${e.message})`);
  }
}

function hasProvidersObject(doc) {
  const verdict = doc !== null && typeof doc === "object" && doc.providers !== null && typeof doc.providers === "object";
  assert(!verdict || (doc !== null && typeof doc === "object"), `a true providers verdict rests on an object document (got ${JSON.stringify(doc)}) — the document is what parseStoreJson read from providers.json, so re-derive the store with bin/migrate-proxy-stage1.sh if it is not one`);
  assert(!verdict || (doc.providers !== null && typeof doc.providers === "object"), `a true providers verdict rests on a non-null providers object (got ${JSON.stringify(doc?.providers)}) — providers.json must declare a providers object; re-derive the store with bin/migrate-proxy-stage1.sh if it does not`);
  return verdict;
}

function isVersion1StoreDoc(doc) {
  const verdict = hasProvidersObject(doc) && doc.version === 1;
  assert(!verdict || doc.version === 1, `a true version verdict rests on version 1 (got ${JSON.stringify(doc?.version)}) — the store doc carries version, image, portBase and providers, and version must be exactly 1; re-derive the store with bin/migrate-proxy-stage1.sh if it is not`);
  assert(!verdict || hasProvidersObject(doc), `a true version verdict rests on a providers object (got ${JSON.stringify(doc?.providers)}) — providers.json must declare a providers object; re-derive the store with bin/migrate-proxy-stage1.sh if it does not`);
  return verdict;
}

function readStoreDoc(file) {
  assert(typeof file === "string" && file.length > 0, `the store path is a non-empty string (got ${JSON.stringify(file)})`);
  if (!existsSync(file)) {
    throw new ProxyConfigError(`no provider store at ${file} — run bin/bootstrap-store.sh once (fresh host: it prompts for the provider keys and GH_TOKEN and writes the store) or bin/migrate-proxy-stage1.sh (a host with an old .sandcastle/.env: it moves the provider keys into the store and pins the upstreams)`);
  }
  const doc = parseStoreJson(file);
  if (!isVersion1StoreDoc(doc)) {
    throw new ProxyConfigError(`${file} is not a version-1 provider store — re-derive it with bin/migrate-proxy-stage1.sh`);
  }
  if (Object.keys(doc.providers).length === 0) throw new ProxyConfigError(`${file} declares zero providers`);
  assert(Object.keys(doc.providers).length > 0, `a surviving store declares at least one provider (got ${Object.keys(doc.providers).length})`);
  return doc;
}

export function read0600EnvFile(file, { missing, absent }) {
  assert(typeof file === "string" && file.length > 0, `the env read names a file (got ${JSON.stringify(file)})`);
  assert(typeof missing === "string" && missing.length > 0, `an env file the store needs refuses by name (got ${JSON.stringify(missing)})`);
  let fd;
  try {
    fd = openSync(file, "r");
  } catch (e) {
    if (e.code === "ENOENT") {
      if (absent !== undefined) return absent;
      throw new ProxyConfigError(missing, { cause: e });
    }
    if (["EACCES", "EPERM"].includes(e.code)) throw new ProxyConfigError(`the key file ${file} could not be opened (${e.message}) — it has to be 0600 and readable by this user; chmod 600 ${file}, then re-run`, { cause: e });
    throw e;
  }
  try {
    const mode = fstatSync(fd).mode & 0o777;
    if (mode !== 0o600) throw new ProxyConfigError(`${file} is not 0600 (got ${mode.toString(8)}) — chmod 600 ${file}, then re-run`);
    const keys = parseEnvText(readFileSync(fd, "utf8"));
    assert(mode === 0o600, `a surviving env file is 0600 (got ${mode.toString(8)} for ${file})`);
    return keys;
  } finally {
    closeSync(fd);
  }
}

export function providerUpstream(name, entry, { where = "", advice = "" } = {}) {
  assert(typeof name === "string" && name.length > 0, `the upstream check names the provider it judges (got ${JSON.stringify(name)})`);
  const prefix = where ? `${where}: ` : "";
  let upstreamUrl;
  try {
    upstreamUrl = new URL(entry.upstream);
  } catch {
    throw new ProxyConfigError(`${prefix}provider '${name}' upstream '${entry.upstream}' is not a valid URL${advice}`);
  }
  if (upstreamUrl.protocol !== "https:" && upstreamUrl.protocol !== "http:") {
    throw new ProxyConfigError(`${prefix}provider '${name}' upstream must be an http:// or https:// URL (got '${upstreamUrl.protocol}')${advice}`);
  }
  assert(upstreamUrl.protocol === "https:" || upstreamUrl.protocol === "http:", `a surviving upstream is an http(s) URL (got ${JSON.stringify(entry.upstream)})`);
  return upstreamUrl;
}

function refuseProviderUpstream(file, name, entry) {
  assert(typeof file === "string" && file.length > 0, `the upstream refusal names a non-empty file path (got ${JSON.stringify(file)})`);
  const upstream = providerUpstream(name, entry, { where: file });
  assert(upstream.protocol === "https:" || upstream.protocol === "http:", `a surviving upstream is an http(s) URL (got ${JSON.stringify(entry.upstream)})`);
}

function refuseProviderPort(file, name, entry) {
  assert(typeof file === "string" && file.length > 0, `the port refusal names a non-empty file path (got ${JSON.stringify(file)})`);
  if (!Number.isInteger(entry?.port) || entry.port < 1024 || entry.port > 65535) {
    throw new ProxyConfigError(`${file}: provider '${name}' has an invalid port (got ${JSON.stringify(entry?.port)})`);
  }
  assert(Number.isInteger(entry.port) && entry.port >= 1024 && entry.port <= 65535, `a surviving provider port is an integer in 1024..65535 (got ${JSON.stringify(entry.port)})`);
}

function refuseProviderLocalFlag(file, name, entry) {
  assert(typeof file === "string" && file.length > 0, `the local-flag refusal names a non-empty file path (got ${JSON.stringify(file)})`);
  if (entry.local !== undefined && typeof entry.local !== "boolean") {
    throw new ProxyConfigError(`${file}: provider '${name}' local must be true or false (got ${JSON.stringify(entry.local)}) — bare booleans in providers.json; the upstream scheme chooses TLS, this flag does not`);
  }
  assert(entry.local === undefined || typeof entry.local === "boolean", `a surviving local flag is absent or a bare boolean (got ${JSON.stringify(entry.local)})`);
}

function refuseProviderApiKeyEnv(file, name, entry) {
  assert(typeof file === "string" && file.length > 0, `the apiKeyEnv refusal names a non-empty file path (got ${JSON.stringify(file)})`);
  assert(typeof entry === "object" && entry !== null, `the apiKeyEnv refusal reads an entry object (got ${JSON.stringify(entry)})`);
  if (entry.apiKeyEnv === undefined || entry.apiKeyEnv === null) return;
  if (typeof entry.apiKeyEnv !== "string" || !ENV_NAME_RE.test(entry.apiKeyEnv)) {
    throw new ProxyConfigError(`${file}: provider '${name}' apiKeyEnv must be a NAME-shaped env identifier or null (got ${JSON.stringify(entry.apiKeyEnv)}) — it becomes a \${NAME} placeholder in the generated config and an --env-file variable name`);
  }
}

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function refuseProviderResolveTo(file, name, entry) {
  assert(typeof file === "string" && file.length > 0, `the resolveTo refusal names a non-empty file path (got ${JSON.stringify(file)})`);
  assert(typeof entry === "object" && entry !== null, `the resolveTo refusal reads an entry object (got ${JSON.stringify(entry)})`);
  if (entry.resolveTo === undefined || entry.resolveTo === null) return;
  if (typeof entry.resolveTo !== "string" || !IPV4_RE.test(entry.resolveTo)) {
    throw new ProxyConfigError(`${file}: provider '${name}' resolveTo must be an IPv4 address or null (got ${JSON.stringify(entry.resolveTo)}) — it pins the upstream hostname to that address inside the sidecar (docker --add-host)`);
  }
}

function refuseProviderShape(file, name, entry) {
  assert(typeof file === "string" && file.length > 0, `the shape check names a non-empty file path (got ${JSON.stringify(file)})`);
  if (typeof entry?.upstream !== "string" || !entry.upstream) {
    throw new ProxyConfigError(`${file}: provider '${name}' has no upstream`);
  }
  assert(typeof entry.upstream === "string" && entry.upstream.length > 0, `a surviving provider entry carries a non-empty upstream (got ${JSON.stringify(entry.upstream)})`);
  refuseProviderUpstream(file, name, entry);
  refuseProviderPort(file, name, entry);
  refuseProviderLocalFlag(file, name, entry);
  refuseProviderApiKeyEnv(file, name, entry);
  refuseProviderResolveTo(file, name, entry);
  assert(Number.isInteger(entry.port) && entry.port >= 1024 && entry.port <= 65535, `a fully validated entry keeps a routable port (got ${JSON.stringify(entry.port)})`);
}

export function loadStore(storeDir) {
  const file = join(resolveStoreDir(storeDir), "providers.json");
  const doc = readStoreDoc(file);
  for (const [name, entry] of Object.entries(doc.providers)) {
    refuseProviderShape(file, name, entry);
  }
  assert(isVersion1StoreDoc(doc), `a loaded store is a version-1 store with a providers object (got ${JSON.stringify(doc)})`);
  assert(
    Object.values(doc.providers).every((e) => typeof e.upstream === "string" && e.upstream && Number.isInteger(e.port) && e.port >= 1024 && e.port <= 65535),
    `every loaded provider entry carries an upstream and a routable port (got ${JSON.stringify(doc.providers)})`,
  );
  return doc;
}

export function loadKeys(storeDir) {
  const file = join(resolveStoreDir(storeDir), "provider-keys.env");
  const keys = read0600EnvFile(file, {
    missing: `no provider key file at ${file} — run bin/migrate-proxy-stage1.sh (it writes the keys there, 0600, outside the repo tree)`,
  });
  assert(keys !== null && typeof keys === "object" && !Array.isArray(keys), `the key file parses to a map of names (got ${typeof keys})`);
  for (const [k, v] of Object.entries(keys)) {
    if (!v) throw new ProxyConfigError(`${file}: ${k} has an empty value`);
  }
  if (GH_RW_TOKEN_NAME in keys) {
    throw new ProxyConfigError(`${file} carries ${GH_RW_TOKEN_NAME} — the read-write GitHub token belongs only in ${join(storeDir, GH_RW_ENV_FILE)}, which the AFK sidecar's --env-file never loads; move the line there`);
  }
  assert(
    Object.values(keys).every((v) => v) && !(GH_RW_TOKEN_NAME in keys),
    `a surviving keys map holds only non-empty values and no ${GH_RW_TOKEN_NAME} (got names ${Object.keys(keys).join(",")})`,
  );
  return keys;
}

export function writeStore(storeDir, store, keys) {
  assert(store !== null && typeof store === "object" && store.providers !== null && typeof store.providers === "object", `writeStore persists a store carrying a providers object (got ${JSON.stringify(store)})`);
  assert(keys !== null && typeof keys === "object", `writeStore persists a keys map (got ${typeof keys})`);
  mkdirSync(storeDir, { recursive: true });
  chmodSync(storeDir, 0o700);
  writeKeysFile(storeDir, keys);
  writePrivateFile(join(storeDir, "providers.json"), JSON.stringify(store, null, 2) + "\n");
}

export function writePrivateFile(file, text) {
  assert(typeof text === "string", `the private write carries the file's text, got ${typeof text}`);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  assert((statSync(file).mode & 0o777) === 0o600, `the written ${basename(file)} is 0600`);
}

export function writeKeysFile(storeDir, keys) {
  assert(keys !== null && typeof keys === "object", `the keys file is written from a keys map (got ${typeof keys})`);
  const keysFile = join(storeDir, "provider-keys.env");
  const keyLines = Object.entries(keys).map(([k, v]) => `${k}=${v}`);
  assert(Object.entries(keys).every(([k, v]) => !`${k}${v}`.includes("\n")), `every keys entry maps to exactly one NAME=value line and the entries of [${Object.keys(keys).join(",")}] carry no newline, and a newline in a key or value would split one entry into lines that no longer round-trip through parseEnvText`);
  writePrivateFile(keysFile, keyLines.join("\n") + "\n");
}

export function loadStoreWithKeys(storeDir) {
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  for (const [name, entry] of Object.entries(store.providers)) {
    if (entry.apiKeyEnv && !keys[entry.apiKeyEnv]) {
      throw new ProxyConfigError(`provider '${name}' needs ${entry.apiKeyEnv} in ${join(storeDir, "provider-keys.env")} — re-run bin/migrate-proxy-stage1.sh`);
    }
  }
  assert(store.providers !== null && typeof store.providers === "object", `the paired load carries a providers object (got ${JSON.stringify(store.providers)})`);
  assert(
    Object.entries(store.providers).every(([, entry]) => !entry.apiKeyEnv || keys[entry.apiKeyEnv]),
    `every provider apiKeyEnv resolves to a loaded key (loaded names ${Object.keys(keys).join(",")})`,
  );
  return { store, keys };
}

export function storeEnvKeyNames(store) {
  assert(store !== null && typeof store === "object" && store.providers !== null && typeof store.providers === "object", `the key-name scan reads a store with a providers object (got ${JSON.stringify(store)})`);
  const names = Object.values(store.providers).map((entry) => entry.apiKeyEnv).filter(Boolean);
  assert(names.every((n) => ENV_NAME_RE.test(n)), `every collected key name is a NAME-shaped env identifier (got ${JSON.stringify(names)})`);
  return names;
}

export function resolveToHostFlags(store) {
  assert(store !== null && typeof store === "object" && store.providers !== null && typeof store.providers === "object", `the host-flag scan reads a store with a providers object (got ${JSON.stringify(store)})`);
  const flags = Object.values(store.providers).filter((e) => e.resolveTo).flatMap((e) => ["--add-host", `${new URL(e.upstream).hostname}:${e.resolveTo}`]);
  assert(
    flags.every((f, i) => (i % 2 === 0 ? f === "--add-host" : f.includes(":"))),
    `host flags alternate --add-host markers with host:address pairs (got ${JSON.stringify(flags)})`,
  );
  return flags;
}
