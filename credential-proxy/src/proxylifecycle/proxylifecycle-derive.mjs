import {
  DEFAULT_PORT_BASE,
  HAPROXY_IMAGE,
  KEYLESS_SENTINEL,
  NETWORK_ALIAS,
  ProxyConfigError,
  assignPorts,
  isLocalUpstream,
} from "./proxylifecycle-shared.mjs";

function requireProvidersMap(modelsDoc) {
  const providers = modelsDoc?.providers;
  if (providers === null || typeof providers !== "object" || Array.isArray(providers)) {
    throw new ProxyConfigError("models.json has no providers object");
  }
  return providers;
}

function requireProviderBaseUrl(name, p) {
  const baseUrl = p?.baseUrl;
  if (typeof baseUrl !== "string" || !baseUrl) {
    throw new ProxyConfigError(`provider '${name}' has no baseUrl — cannot pin an upstream`);
  }
  return baseUrl;
}

function providerUpstreamHost(name, baseUrl) {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    throw new ProxyConfigError(`provider '${name}' baseUrl '${baseUrl}' is not a valid URL`);
  }
}

function refuseProxyAliasHost(name, host) {
  if (host !== NETWORK_ALIAS) return;
  throw new ProxyConfigError(`provider '${name}' baseUrl already points at the proxy (${NETWORK_ALIAS}) — models.json is already migrated; restore the original baseUrl or delete the store and re-derive from a pre-migration models.json`);
}

function providerApiKeyEnv(name, p) {
  const apiKey = typeof p.apiKey === "string" ? p.apiKey : "";
  if (!apiKey || apiKey === KEYLESS_SENTINEL) return null;
  const m = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(apiKey);
  if (!m) {
    throw new ProxyConfigError(`provider '${name}' apiKey is neither an env reference nor the keyless sentinel — refusing (literal keys must never be copied)`);
  }
  return m[1];
}

function deriveProviderEntry(name, p, port) {
  const baseUrl = requireProviderBaseUrl(name, p);
  const host = providerUpstreamHost(name, baseUrl);
  refuseProxyAliasHost(name, host);
  return {
    port,
    upstream: baseUrl,
    apiKeyEnv: providerApiKeyEnv(name, p),
    local: isLocalUpstream(baseUrl),
  };
}

export function deriveStoreFromModels(modelsDoc, opts = {}) {
  const providers = requireProvidersMap(modelsDoc);
  const names = Object.keys(providers);
  if (names.length === 0) throw new ProxyConfigError("models.json declares zero providers — nothing to proxy");
  const portBase = opts.portBase ?? DEFAULT_PORT_BASE;
  const ports = assignPorts(names, portBase);
  const entries = {};
  for (const name of names) {
    entries[name] = deriveProviderEntry(name, providers[name] ?? {}, ports[name]);
  }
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
  return `http://${NETWORK_ALIAS}:${port}${PROXY_BASE_SUFFIX[api] ?? "/v1"}`;
}

export function proxyModelsDoc(modelsDoc, store) {
  const out = JSON.parse(JSON.stringify(modelsDoc));
  for (const [name, p] of Object.entries(out.providers)) {
    const entry = store.providers[name];
    if (!entry) {
      throw new ProxyConfigError(`store has no entry for provider '${name}' — re-derive the store or add the provider to it, then re-run migrate`);
    }
    p.baseUrl = proxyBaseUrl(entry.port, p.api);
    if (entry.apiKeyEnv) p.apiKey = KEYLESS_SENTINEL;
  }
  return out;
}
