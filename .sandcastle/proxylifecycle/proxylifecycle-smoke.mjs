import assert from "node:assert";
import { join } from "node:path";
import {
  HAPROXY_IMAGE,
  NETWORK_ALIAS,
  STATE_PROBE_FMT,
  resolveStoreDir,
} from "./proxylifecycle-shared.mjs";
import { dockerCli, dockerOut } from "./proxylifecycle-docker.mjs";
import { loadStore, loadKeys, resolveToHostFlags } from "./proxylifecycle-store.mjs";
import { haproxyConfig } from "./proxylifecycle-config.mjs";
import { haproxyValidate } from "./proxylifecycle-validate.mjs";
import { startProxyLifecycle } from "./proxylifecycle-lifecycle.mjs";

function probeProvider(runDocker, network, image, provider, entry) {
  assert(typeof entry.port === "number" && entry.port > 0, "the provider probe targets a real provider port");
  const url = `http://${NETWORK_ALIAS}:${entry.port}/v1/models`;
  const out = String(runDocker(["run", "--rm", "--network", network, image ?? HAPROXY_IMAGE, "sh", "-c", `wget -T 5 -O - -S ${url} 2>&1 || true`]));
  const codeMatch = /HTTP\/1\.[01] (\d{3})/.exec(out);
  const code = codeMatch ? Number(codeMatch[1]) : undefined;
  const result = { provider, port: entry.port, url, code, output: out, ok: code !== undefined && code >= 200 && code < 300 };
  assert(result.code === undefined || (result.code >= 100 && result.code <= 599), "a parsed probe code is a real HTTP status code");
  assert(!result.ok || (result.code >= 200 && result.code < 300), "a provider probe only passes on a 2xx status");
  return result;
}

function smokeProbes(runDocker, life, store) {
  assert(typeof store.providers === "object" && store.providers !== null, "the smoke run needs the store's provider map");
  const probes = Object.entries(store.providers).map(([provider, entry]) =>
    probeProvider(runDocker, life.network, store.image, provider, entry));
  assert(probes.length === Object.keys(store.providers).length, "every provider in the store gets exactly one smoke probe");
  return probes;
}

export async function proxySmoke(opts = {}) {
  assert(typeof opts === "object" && opts !== null, "the smoke run needs an options object");
  const storeDir = resolveStoreDir(opts.storeDir);
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  const envFile = opts.envFile ?? join(storeDir, "provider-keys.env");
  const validateFn = opts.validateFn ?? ((s, k) => haproxyValidate(haproxyConfig(s, k), { envFile, addHostFlags: resolveToHostFlags(s) }));
  const cert = validateFn(store, keys);
  const life = await startProxyLifecycle({ storeDir, docker: opts.docker, noSignalHandlers: opts.noSignalHandlers });
  try {
    const runDocker = opts.docker ?? dockerCli;
    const probes = smokeProbes(runDocker, life, store);
    const ok = probes.every((p) => p.ok);
    const degraded = probes.some((p) => p.code !== undefined && p.code >= 500);
    let sidecarState;
    let sidecarLogs;
    if (!ok) {
      sidecarState = dockerOut(runDocker, ["inspect", "-f", STATE_PROBE_FMT, life.container]).trim();
      sidecarLogs = dockerOut(runDocker, ["logs", life.container]);
    }
    const result = { ok, degraded, probes, sidecarState, sidecarLogs, cert };
    assert(!result.degraded || !result.ok, "a degraded smoke run is never a fully passing one");
    return result;
  } finally {
    if (!opts.keep) await life.teardown();
  }
}
