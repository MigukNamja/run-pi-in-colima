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

function probeProvider({ runDocker, network, image, provider, port }) {
  assert(typeof port === "number" && port > 0, `the provider probe targets a real provider port (got ${JSON.stringify(port)} for ${JSON.stringify(provider)})`);
  const url = `http://${NETWORK_ALIAS}:${port}/v1/models`;
  const out = String(runDocker(["run", "--rm", "--network", network, image ?? HAPROXY_IMAGE, "sh", "-c", `wget -T 5 -O - -S ${url} 2>&1 || true`]));
  const codeMatch = /HTTP\/1\.[01] (\d{3})/.exec(out);
  const code = codeMatch ? Number(codeMatch[1]) : undefined;
  const result = { provider, port, url, code, output: out, ok: code !== undefined && code >= 200 && code < 300 };
  assert(result.code === undefined || (result.code >= 100 && result.code <= 599), `a parsed probe code is a real HTTP status code (${JSON.stringify(result.provider)} read status ${JSON.stringify(result.code)} out of ${JSON.stringify(out.split("\n")[0])})`);
  assert(!result.ok || (result.code >= 200 && result.code < 300), `a provider probe only passes on a 2xx status (${JSON.stringify(result.provider)} passed with status ${JSON.stringify(result.code)} from ${JSON.stringify(url)})`);
  return result;
}

function sidecarEvidence(runDocker, life) {
  assert(typeof runDocker === "function", `the sidecar evidence asks ${typeof runDocker} to inspect and log the container, when it needs a docker runner`);
  assert(life.container === life.container?.trim() && life.container.length > 0, `the sidecar evidence reads the container's state and logs from a named container (got ${JSON.stringify(life.container)})`);
  const sidecarState = dockerOut(runDocker, ["inspect", "-f", STATE_PROBE_FMT, life.container]).trim();
  const sidecarLogs = dockerOut(runDocker, ["logs", life.container]);
  assert(sidecarState.length > 0, `the failing sidecar's state probe names a container state (got ${JSON.stringify(sidecarState)} for ${JSON.stringify(life.container)})`);
  return { sidecarState, sidecarLogs };
}

function smokeProbes(runDocker, life, store) {
  assert(typeof store.providers === "object" && store.providers !== null, `the smoke run needs the store's provider map (got ${JSON.stringify(store.providers)})`);
  const probes = Object.entries(store.providers).map(([provider, entry]) =>
    probeProvider({ runDocker, network: life.network, image: store.image, provider, port: entry.port }));
  assert(probes.length === Object.keys(store.providers).length, "every provider in the store gets exactly one smoke probe");
  return probes;
}

function smokeResult({ probes, cert }) {
  assert(Array.isArray(probes), `the smoke verdict reads one probe per provider (got ${JSON.stringify(probes)})`);
  const ok = probes.every((p) => p.ok);
  const result = { ok, degraded: probes.some((p) => p.code !== undefined && p.code >= 500), probes, cert };
  assert(!result.degraded || !result.ok, "a degraded smoke run is never a fully passing one");
  return result;
}

export async function proxySmoke(opts = {}) {
  assert(typeof opts === "object" && opts !== null, `the smoke run needs an options object (got ${JSON.stringify(opts)})`);
  const storeDir = resolveStoreDir(opts.storeDir);
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  const envFile = opts.envFile ?? join(storeDir, "provider-keys.env");
  const validateFn = opts.validateFn ?? ((s, k) => haproxyValidate(haproxyConfig(s, k), { envFile, addHostFlags: resolveToHostFlags(s) }));
  const cert = validateFn(store, keys);
  const life = await startProxyLifecycle({ storeDir, docker: opts.docker, noSignalHandlers: opts.noSignalHandlers });
  try {
    const runDocker = opts.docker ?? dockerCli;
    const result = smokeResult({ probes: smokeProbes(runDocker, life, store), cert });
    if (result.ok) {
      assert(result.probes.length > 0, `a passing smoke run read at least one provider probe (probed ${JSON.stringify(result.probes.map((p) => p.provider))} of the store's ${JSON.stringify(Object.keys(store.providers))})`);
      return result;
    }
    return { ...result, ...sidecarEvidence(runDocker, life) };
  } finally {
    if (!opts.keep) await life.teardown();
  }
}
