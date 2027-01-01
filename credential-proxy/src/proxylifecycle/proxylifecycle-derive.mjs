import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PORT_BASE,
  HAPROXY_IMAGE,
  KEYLESS_SENTINEL,
  NETWORK_ALIAS,
  ProxyConfigError,
  assignPorts,
  isLocalUpstream,
  resolveStoreDir,
} from "./proxylifecycle-shared.mjs";

export function readModelsInputs(opts, { command, needs }) {
  assert(typeof opts === "object" && opts !== null, `${command} resolves its inputs from an options object (got ${typeof opts})`);
  assert(typeof needs === "string" && needs.length > 0, `a command that needs a models path refuses by naming it (got ${JSON.stringify(needs)})`);
  const modelsPath = opts.modelsPath;
  assert(typeof modelsPath === "string" && modelsPath.length > 0, `${command} names the models path it derives from (got ${JSON.stringify(modelsPath)})`);
  const storeDir = resolveStoreDir(opts.storeDir);
  const modelsDoc = JSON.parse(readFileSync(modelsPath, "utf8"));
  const storeFile = join(storeDir, "providers.json");
  assert(storeFile.startsWith(storeDir) && storeFile.endsWith("providers.json"), `the derived store file sits in the store dir this command resolved (${storeFile} under ${storeDir})`);
  return { modelsPath, storeDir, modelsDoc, storeFile };
}

const NO_PROVIDERS_REFUSAL = "models.json has no providers object — the document carries its providers as a name → { baseUrl, apiKey } map; bin/init-repo.sh writes one at .sandcastle/models.json, so run it once and point --models there, then re-run";

export function requireProvidersMap(modelsDoc, { refuse = NO_PROVIDERS_REFUSAL } = {}) {
  assert(typeof refuse === "string" && refuse.length > 0, `a document with no providers object refuses by name (got ${JSON.stringify(refuse)})`);
  const providers = modelsDoc?.providers;
  if (providers === null || typeof providers !== "object" || Array.isArray(providers)) {
    throw new ProxyConfigError(refuse);
  }
  assert(providers === modelsDoc.providers, "the providers map returned is the document's own");
  return providers;
}

function requireProviderBaseUrl(name, p) {
  const baseUrl = p?.baseUrl;
  assert(typeof name === "string" && name.length > 0, `the baseUrl requirement names a provider (got ${JSON.stringify(name)})`);
  if (typeof baseUrl !== "string" || !baseUrl) {
    throw new ProxyConfigError(`provider '${name}' has no baseUrl — cannot pin an upstream; set its baseUrl in models.json, then re-run`);
  }
  assert(typeof baseUrl === "string" && baseUrl.length > 0, `a surviving provider baseUrl is a non-empty string (provider '${name}' got ${JSON.stringify(baseUrl)})`);
  return baseUrl;
}

function providerUpstreamHost(name, baseUrl) {
  assert(typeof name === "string" && name.length > 0, `the host extraction names a provider (got ${JSON.stringify(name)})`);
  assert(typeof baseUrl === "string" && baseUrl.length > 0, `the host extraction parses a non-empty baseUrl (provider '${name}' got ${JSON.stringify(baseUrl)})`);
  try {
    return new URL(baseUrl).hostname;
  } catch {
    throw new ProxyConfigError(`provider '${name}' baseUrl '${baseUrl}' is not a valid URL — set it to an absolute http:// or https:// URL in the models file, then re-run`);
  }
}

function refuseProxyAliasHost(name, host) {
  assert(typeof name === "string" && name.length > 0, `the alias refusal names a provider (got ${JSON.stringify(name)})`);
  assert(typeof host === "string", `the alias refusal compares a string hostname (got ${JSON.stringify(host)})`);
  if (host !== NETWORK_ALIAS) return;
  throw new ProxyConfigError(`provider '${name}' baseUrl already points at the proxy (${NETWORK_ALIAS}) — models.json is already migrated; restore the original baseUrl or delete the store and re-derive from a pre-migration models.json`);
}

export function proxyShapeHost(baseUrl) {
  assert(typeof baseUrl === "string" || baseUrl === undefined || baseUrl === null, "the shape probe judges a base URL string or an absent one");
  try {
    const host = new URL(baseUrl ?? "").hostname;
    assert(host === host.toLowerCase(), "a parsed proxy-shape host is lower-cased");
    return host;
  } catch {
    return "";
  }
}

function providerApiKeyEnv(name, p) {
  assert(typeof name === "string" && name.length > 0, `the apiKey derivation names a provider (got ${JSON.stringify(name)})`);
  assert(p !== null && typeof p === "object", `the apiKey derivation reads a provider entry (provider '${name}' got ${JSON.stringify(p)})`);
  const apiKey = typeof p.apiKey === "string" ? p.apiKey : "";
  if (!apiKey || apiKey === KEYLESS_SENTINEL) return null;
  const m = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(apiKey);
  if (!m) {
    throw new ProxyConfigError(`provider '${name}' apiKey is neither an env reference nor the keyless sentinel — refusing (literal keys must never be copied); name the environment variable it lives in, then re-run`);
  }
  assert(/^[A-Za-z_][A-Za-z0-9_]*$/.test(m[1]), `a derived apiKeyEnv is a NAME-shaped identifier (provider '${name}' referenced ${JSON.stringify(m[1])})`);
  return m[1];
}

export function deriveProviderEntry(name, p, port) {
  assert(Number.isInteger(port) && port >= 1024 && port <= 65535, `the derived entry gets a routable port (got ${JSON.stringify(port)}); assignPorts derived it from the provider's position, so re-derive the store if it is out of range`);
  const baseUrl = requireProviderBaseUrl(name, p);
  const host = providerUpstreamHost(name, baseUrl);
  refuseProxyAliasHost(name, host);
  const entry = {
    port,
    upstream: baseUrl,
    apiKeyEnv: providerApiKeyEnv(name, p),
    local: isLocalUpstream(baseUrl),
  };
  assert(entry.upstream === baseUrl && entry.port === port, "the derived entry pins the provider's own upstream and port; both are the ones read from the models.json entry, so a mismatch means the entry was rebuilt between the read and the pin");
  return entry;
}

export function deriveStoreFromModels(modelsDoc, opts = {}) {
  const providers = requireProvidersMap(modelsDoc);
  const names = Object.keys(providers);
  if (names.length === 0) throw new ProxyConfigError("models.json declares zero providers — nothing to proxy; add a provider to its providers object, then re-run");
  const portBase = opts.portBase ?? DEFAULT_PORT_BASE;
  const ports = assignPorts(names, portBase);
  const entries = {};
  for (const name of names) {
    entries[name] = deriveProviderEntry(name, providers[name] ?? {}, ports[name]);
  }
  assert(Object.keys(entries).length === names.length, "every declared provider gets exactly one derived entry");
  assert(names.every((name) => entries[name]?.upstream === providers[name]?.baseUrl), `every derived entry pins its provider's baseUrl (derived ${JSON.stringify(names.map((name) => [name, entries[name]?.upstream ?? null]))} against ${JSON.stringify(names.map((name) => [name, providers[name]?.baseUrl ?? null]))})`);
  return {
    version: 1,
    image: opts.image ?? HAPROXY_IMAGE,
    portBase,
    providers: entries,
  };
}

const PROXY_BASE_SUFFIX = {
  "anthropic-messages": "",
};

function proxyBaseUrl(port, api) {
  assert(Number.isInteger(port) && port >= 1024 && port <= 65535, `the proxy base URL embeds a routable port (got ${JSON.stringify(port)}); the port is the one the store entry carries, so re-derive the store if it is out of range`);
  const url = `http://${NETWORK_ALIAS}:${port}${PROXY_BASE_SUFFIX[api] ?? "/v1"}`;
  assert(new URL(url).port === String(port), "the proxy base URL parses back to the entry port; the URL is built from that same port, so a mismatch means the port constant changed shape");
  return url;
}

export function proxyModelsDoc(modelsDoc, store) {
  assert(store !== null && typeof store === "object" && store.providers !== null && typeof store.providers === "object", `the rewrite routes through a store with a providers object (got ${JSON.stringify(store !== null && typeof store === "object" ? Object.keys(store) : store)})`);
  const out = JSON.parse(JSON.stringify(modelsDoc));
  for (const [name, p] of Object.entries(out.providers)) {
    const entry = store.providers[name];
    if (!entry) {
      throw new ProxyConfigError(`store has no entry for provider '${name}' — re-derive the store or add the provider to it, then re-run migrate`);
    }
    p.baseUrl = proxyBaseUrl(entry.port, p.api);
    if (entry.apiKeyEnv) p.apiKey = KEYLESS_SENTINEL;
  }
  assert(
    Object.values(out.providers).every((p) => p.baseUrl.startsWith(`http://${NETWORK_ALIAS}:`)),
    `every rewritten provider points at the ${NETWORK_ALIAS} alias (rewritten ${JSON.stringify(Object.entries(out.providers).map(([k, p]) => [k, p.baseUrl]))})`,
  );
  return out;
}
