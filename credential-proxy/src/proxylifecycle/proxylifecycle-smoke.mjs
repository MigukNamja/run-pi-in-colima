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
  const url = `http://${NETWORK_ALIAS}:${entry.port}/v1/models`;
  const out = String(runDocker(["run", "--rm", "--network", network, image ?? HAPROXY_IMAGE, "sh", "-c", `wget -T 5 -O - -S ${url} 2>&1 || true`]));
  const codeMatch = /HTTP\/1\.[01] (\d{3})/.exec(out);
  const code = codeMatch ? Number(codeMatch[1]) : undefined;
  return { provider, port: entry.port, url, code, output: out, ok: code !== undefined && code >= 200 && code < 300 };
}

function smokeProbes(runDocker, life, store) {
  return Object.entries(store.providers).map(([provider, entry]) =>
    probeProvider(runDocker, life.network, store.image, provider, entry));
}

export async function proxySmoke(opts = {}) {
  const storeDir = resolveStoreDir(opts.storeDir);
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  const envFile = opts.envFile ?? join(storeDir, "provider-keys.env");
  const validateFn = opts.validateFn ?? ((s, k) => haproxyValidate(haproxyConfig(s, k), { envFile, addHostFlags: resolveToHostFlags(s) }));
  const cert = validateFn(store, keys);
  const runDocker = opts.docker ?? dockerCli;
  const life = await startProxyLifecycle({ storeDir, docker: opts.docker, noSignalHandlers: opts.noSignalHandlers });
  try {
    const probes = smokeProbes(runDocker, life, store);
    const ok = probes.every((p) => p.ok);
    const degraded = probes.some((p) => p.code !== undefined && p.code >= 500);
    let sidecarState;
    let sidecarLogs;
    if (!ok) {
      sidecarState = dockerOut(runDocker, ["inspect", "-f", STATE_PROBE_FMT, life.container]).trim();
      sidecarLogs = dockerOut(runDocker, ["logs", life.container]);
    }
    return { ok, degraded, probes, sidecarState, sidecarLogs, cert };
  } finally {
    if (!opts.keep) await life.teardown();
  }
}
