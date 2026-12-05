import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  HAPROXY_IMAGE,
  NETWORK_ALIAS,
  PROXY_LABEL,
  PROXY_LABEL_STAGE,
  PROXY_LABEL_START,
  ProxyConfigError,
  resolveStoreDir,
} from "./proxylifecycle-shared.mjs";
import { dockerCli, dockerOut, waitUntilRunning } from "./proxylifecycle-docker.mjs";
import { runEgressProbe } from "./proxylifecycle-egress.mjs";
import { loadStoreWithKeys } from "./proxylifecycle-store.mjs";
import { npmClientEnv } from "./proxylifecycle-npm.mjs";
import { GITHUB_PEM_PATH, GITHUB_TOKEN_NAME, githubClientEnv, writeGithubCa } from "./proxylifecycle-github.mjs";
import { haproxyConfig } from "./proxylifecycle-config.mjs";
import { assertNoGhRwRoute, loadGhRwKeys, startGhRwSidecar } from "./proxylifecycle-ghrw.mjs";
import { assertNoObsidianRoute, loadObsidianKeys, startObsidianSidecar } from "./proxylifecycle-obsidian.mjs";
import { proveEgressLog, startEgressIfAsked } from "./proxylifecycle-egresslog.mjs";
import { describeFailedStart, verifyCopiedConfig } from "./proxylifecycle-postmortem.mjs";

function createRunIdentity() {
  const runId = randomUUID().slice(0, 8);
  const networkName = `rpi-proxy-${runId}`;
  const started = String(Math.floor(Date.now() / 1000));
  return { runId, networkName, containerName: networkName, started };
}

function writeGeneratedConfig(store, keys, stewardSubnet = null, gateway = null) {
  const configDir = mkdtempSync(join(tmpdir(), "rpi-proxy-"));
  chmodSync(configDir, 0o700);
  const cfgPath = join(configDir, "haproxy.cfg");
  try {
    const github = keys[GITHUB_TOKEN_NAME] ? writeGithubCa(configDir) : null;
    const cfgText = haproxyConfig(store, keys, { ...(github ? { github: {}, npm: {} } : {}), ...(stewardSubnet ? { steward: true, stewardSubnet } : {}), ...(gateway ? { gateway, gatewaySubnet: gateway.subnet } : {}) });
    writeFileSync(cfgPath, cfgText, { mode: 0o644 });
    chmodSync(cfgPath, 0o644);
    return { configDir, cfgPath, cfgText, github };
  } catch (e) {
    removeConfigDir(configDir);
    throw e;
  }
}

function removeConfigDir(configDir) {
  try {
    rmSync(configDir, { recursive: true, force: true });
  } catch {
  }
}

function makeTeardown(runDocker, { containerName, networkName, configDir }) {
  let tornDown = false;
  return async () => {
    if (tornDown) return;
    tornDown = true;
    try {
      runDocker(["rm", "-f", containerName]);
    } catch (e) {
      process.stderr.write(`credproxy: sidecar removal failed (${e.message}) — the reaper collects it\n`);
    }
    try {
      runDocker(["network", "rm", networkName]);
    } catch (e) {
      process.stderr.write(`credproxy: network removal failed (${e.message}) — the reaper collects it\n`);
    }
    removeConfigDir(configDir);
  };
}

function resolveToHostFlags(store) {
  return Object.values(store.providers).filter((e) => e.resolveTo).flatMap((e) => ["--add-host", `${new URL(e.upstream).hostname}:${e.resolveTo}`]);
}

async function startSidecar(runDocker, { storeDir, store, containerName, networkName, started, cfgPath, cfgText, configDir, internal, github }) {
  runDocker([
    "create",
    "--name", containerName,
    "--network", networkName,
    "--network-alias", NETWORK_ALIAS,
    "--label", `${PROXY_LABEL}=${PROXY_LABEL_STAGE}`,
    "--label", `${PROXY_LABEL_START}=${started}`,
    "--add-host", "host.docker.internal:host-gateway",
    ...resolveToHostFlags(store),
    "--env-file", join(storeDir, "provider-keys.env"),
    "--entrypoint", "haproxy",
    store.image ?? HAPROXY_IMAGE,
    "-f", "/usr/local/etc/haproxy/haproxy.cfg", "-db",
  ]);
  runDocker(["cp", cfgPath, `${containerName}:/usr/local/etc/haproxy/haproxy.cfg`]);
  verifyCopiedConfig(runDocker, containerName, cfgText);
  if (github) runDocker(["cp", github.pemFile, `${containerName}:${GITHUB_PEM_PATH}`]);
  if (internal) runDocker(["network", "connect", "bridge", containerName]);
  runDocker(["start", containerName]);
  const verdict = await waitUntilRunning(runDocker, containerName);
  if (verdict) throw new ProxyConfigError(await describeFailedStart(runDocker, containerName, configDir, verdict, store.image ?? HAPROXY_IMAGE));
}

function installSignalTeardown(teardown, opts) {
  if (opts.noSignalHandlers || process.env.RPI_PROXY_NO_SIGNAL_TEARDOWN) return;
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      void teardown();
    });
  }
}

function proxyHandle({ store, runId, networkName, containerName, configDir, teardown, github, githubRw, obsidian, egress }) {
  return {
    obsidian: obsidian ? { env: obsidian.env, container: obsidian.container } : null,
    egressLog: egress ? { env: egress.env, container: egress.container, logPath: egress.logPath } : null,
    githubRw: githubRw ? { caFile: githubRw.caFile, env: githubRw.env, mounts: githubRw.mounts, container: githubRw.container } : null,
    github: github ? { caFile: github.caFile, env: githubClientEnv(github.caFile) } : null,
    npmRoute: github ? { env: npmClientEnv(github.caFile) } : null,
    runId,
    network: networkName,
    container: containerName,
    configDir,
    ports: Object.fromEntries(Object.entries(store.providers).map(([name, entry]) => [name, entry.port])),
    baseUrlFor: (name) => {
      const entry = store.providers[name];
      if (!entry) throw new ProxyConfigError(`no proxy route for provider '${name}'`);
      return `http://${NETWORK_ALIAS}:${entry.port}/v1`;
    },
    teardown,
  };
}

const INTERNAL_NETWORK_FLAGS = ["--internal", "-o", "com.docker.network.bridge.gateway_mode_ipv4=isolated"];

function networkSubnet(runDocker, network) {
  return String(runDocker(["network", "inspect", network, "--format", "{{range .IPAM.Config}}{{if not (eq .Subnet \"\")}}{{.Subnet}} {{end}}{{end}}"])).trim().split(/\s+/).find((s) => /^\d+\.\d+\.\d+\.\d+\//.test(s)) ?? "";
}

function networkGateway(runDocker, network) {
  const subnet = networkSubnet(runDocker, network);
  const m = /^(\d+\.\d+\.\d+)\.\d+\/\d+$/.exec(subnet);
  if (!m) throw new ProxyConfigError(`cannot read the IPv4 subnet of ${network} to probe its gateway (got '${subnet}')`);
  return `${m[1]}.1`;
}

async function proveEgress(runDocker, probe, { network, store, teardown, containerName }) {
  if (!probe) return;
  const ports = Object.values(store.providers).map((p) => p.port);
  const { ok } = runEgressProbe({ runDocker: (a) => String(runDocker(a)), network, image: probe.image, ports, log: probe.log, gateway: networkGateway(runDocker, network) });
  if (ok) return;
  for (const l of String(dockerOut(runDocker, ["logs", "--tail", "25", containerName])).split("\n").filter(Boolean)) probe.log(`AFK egress: sidecar: ${l}`);
  for (const l of String(dockerOut(runDocker, ["exec", containerName, "netstat", "-ltn"])).split("\n").filter(Boolean)) probe.log(`AFK egress: sidecar listening: ${l}`);
  await teardown();
  throw new ProxyConfigError("the sandbox egress probe failed: a blocked destination was reachable or an allowed one was not — the AFK egress lines above name each");
}

function createNetworkAndConfig(runDocker, opts, { store, keys, internal, started, networkName }) {
  const createNetwork = () => runDocker(["network", "create", ...(internal ? INTERNAL_NETWORK_FLAGS : []), "--label", `${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--label", `${PROXY_LABEL_START}=${started}`, networkName]);
  if (!opts.steward && !opts.gateway) {
    const plain = writeGeneratedConfig(store, keys);
    createNetwork();
    return plain;
  }
  createNetwork();
  try {
    const subnet = networkSubnet(runDocker, networkName) || "none";
    return writeGeneratedConfig(store, keys, opts.steward ? subnet : null, opts.gateway ? { ...opts.gateway, subnet } : null);
  } catch (e) {
    runDocker(["network", "rm", networkName]);
    throw e;
  }
}

export async function startProxyLifecycle(opts = {}) {
  const storeDir = resolveStoreDir(opts.storeDir);
  const runDocker = opts.docker ?? dockerCli;
  const { store, keys } = loadStoreWithKeys(storeDir);
  const { runId, networkName, containerName, started } = createRunIdentity();
  const internal = Boolean(opts.internalNetwork ?? process.env.RPI_PROXY_INTERNAL_NETWORK);
  const generated = createNetworkAndConfig(runDocker, opts, { store, keys, internal, started, networkName });
  const { configDir, cfgPath, cfgText, github } = generated;
  const teardown = makeTeardown(runDocker, { containerName, networkName, configDir });
  try {
    await startSidecar(runDocker, { storeDir, store, containerName, networkName, started, cfgPath, cfgText, configDir, internal, github });
  } catch (e) {
    removeConfigDir(configDir);
    throw e;
  }
  const rw = await startRwIfAsked(runDocker, opts, { storeDir, store, networkName, runId, started, internal, teardown });
  const obsidian = await startObsidianIfAsked(runDocker, opts, { storeDir, store, networkName, runId, started, internal, teardown: async () => {
    await rw?.teardown();
    await teardown();
  } });
  let egress = null;
  const fullTeardown = async () => {
    await egress?.teardown();
    await obsidian?.teardown();
    await rw?.teardown();
    await teardown();
  };
  egress = await startEgressIfAsked(runDocker, opts, { storeDir, store, networkName, runId, started, internal, teardown: fullTeardown });
  installSignalTeardown(fullTeardown, opts);
  await proveEgress(runDocker, opts.egressProbe, { network: networkName, store, teardown: fullTeardown, containerName });
  await proveEgressLog(runDocker, opts, egress, networkName, fullTeardown);
  return proxyHandle({ store, runId, networkName, containerName, configDir, teardown: fullTeardown, github, githubRw: rw, obsidian, egress });
}

async function startRwIfAsked(runDocker, opts, { storeDir, store, networkName, runId, started, internal, teardown }) {
  if (!opts.githubRw) {
    assertNoGhRwRoute(runDocker, networkName);
    return null;
  }
  try {
    const keys = loadGhRwKeys(storeDir);
    if (!keys) return null;
    return await startGhRwSidecar(runDocker, { storeDir, keys, network: networkName, runId, started, internal, image: store.image });
  } catch (e) {
    await teardown();
    throw e;
  }
}

async function startObsidianIfAsked(runDocker, opts, { storeDir, store, networkName, runId, started, internal, teardown }) {
  if (!opts.obsidian) {
    assertNoObsidianRoute(runDocker, networkName);
    return null;
  }
  try {
    const keys = loadObsidianKeys(storeDir);
    if (!keys) return null;
    return await startObsidianSidecar(runDocker, { storeDir, keys, network: networkName, runId, started, internal, image: store.image });
  } catch (e) {
    await teardown();
    throw e;
  }
}
