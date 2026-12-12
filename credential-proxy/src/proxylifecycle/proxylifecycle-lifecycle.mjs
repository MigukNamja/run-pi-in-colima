import assert from "node:assert";
import { existsSync, mkdtempSync, rmSync, writeFileSync, chmodSync, writeSync } from "node:fs";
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
import { armSignalPolicy } from "./proxylifecycle-signalpolicy.mjs";
import { runEgressProbe } from "./proxylifecycle-egress.mjs";
import { loadStoreWithKeys, resolveToHostFlags } from "./proxylifecycle-store.mjs";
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
  const containerName = networkName;
  const started = String(Math.floor(Date.now() / 1000));
  assert(/^[0-9a-f]{8}$/.test(runId), `the run id ${JSON.stringify(runId)} is eight hex characters`);
  assert(networkName === `rpi-proxy-${runId}` && containerName === networkName, "the network and container are named for the run");
  assert(/^\d+$/.test(started), `the start stamp ${JSON.stringify(started)} is decimal unix seconds`);
  return { runId, networkName, containerName, started };
}

function writeGeneratedConfig(store, keys, stewardSubnet = null, gateway = null) {
  assert(store !== null, "config generation reads a non-null store");
  assert(typeof store === "object", "config generation reads a store object");
  assert(store.providers !== null, "config generation reads a store with a providers object");
  assert(typeof store.providers === "object", "the providers value is an object");
  assert(keys !== null, "config generation reads a non-null keys map");
  assert(typeof keys === "object", "config generation reads a keys object");
  const configDir = mkdtempSync(join(tmpdir(), "rpi-proxy-"));
  chmodSync(configDir, 0o700);
  try {
    const cfgPath = join(configDir, "haproxy.cfg");
    const github = keys[GITHUB_TOKEN_NAME] ? writeGithubCa(configDir) : null;
    const cfgText = haproxyConfig(store, keys, { ...(github ? { github: {}, npm: {} } : {}), ...(stewardSubnet ? { steward: true, stewardSubnet } : {}), ...(gateway ? { gateway, gatewaySubnet: gateway.subnet } : {}) });
    writeFileSync(cfgPath, cfgText, { mode: 0o644 });
    chmodSync(cfgPath, 0o644);
    assert(typeof cfgText === "string", "the generated haproxy config is text");
    assert(cfgText.length > 0, `the generated haproxy config is non-empty, got ${cfgText.length} characters`);
    assert(existsSync(cfgPath), `the generated config file ${JSON.stringify(cfgPath)} exists on disk`);
    return { configDir, cfgPath, cfgText, github };
  } catch (e) {
    removeConfigDir(configDir);
    throw e;
  }
}

function removeConfigDir(configDir) {
  assert(typeof configDir === "string" && configDir.length > 0, `the config dir path ${JSON.stringify(configDir)} is a non-empty string`);
  assert(configDir.includes("rpi-proxy"), `only the rpi-proxy config dir ${JSON.stringify(configDir)} is ever removed`);
  try {
    rmSync(configDir, { recursive: true, force: true });
  } catch {
  }
}

function warnTeardown(what, e) {
  try {
    writeSync(2, `credproxy: ${what} failed (${e.message}) — the reaper collects it\n`);
  } catch {
  }
}

function makeTeardown(runDocker, { containerName, networkName, configDir }) {
  assert(typeof containerName === "string" && containerName.length > 0, `the teardown names the container to remove, got ${JSON.stringify(containerName)}`);
  assert(typeof networkName === "string" && networkName.length > 0, `the teardown names the network to remove, got ${JSON.stringify(networkName)}`);
  let tornDown = false;
  return async () => {
    if (tornDown) return;
    tornDown = true;
    try {
      runDocker(["rm", "-f", containerName]);
    } catch (e) {
      warnTeardown("sidecar removal", e);
    }
    try {
      runDocker(["network", "rm", networkName]);
    } catch (e) {
      warnTeardown("network removal", e);
    }
    removeConfigDir(configDir);
  };
}

async function startSidecar(runDocker, { storeDir, store, containerName, networkName, started, cfgPath, cfgText, configDir, internal, github }) {
  assert(typeof containerName === "string" && containerName.length > 0, `the sidecar starts under the container name ${JSON.stringify(containerName)}`);
  assert(typeof cfgText === "string" && cfgText.length > 0, `the sidecar is handed a haproxy config of ${typeof cfgText} and ${String(cfgText?.length)} characters`);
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

const HANGUP_EXIT_CODE = 129;
export const LIFECYCLE_SIGNAL_POLICY = Object.freeze({
  signals: Object.freeze(["SIGINT", "SIGTERM", "SIGHUP"]),
  once: "per-signal",
  disarm: false,
  deferred: true,
  reraise: "none",
  exitCodes: Object.freeze({ SIGHUP: HANGUP_EXIT_CODE }),
});

export function installSignalTeardown(teardown, opts) {
  assert(typeof teardown === "function", "signal handlers drive a teardown function");
  assert(typeof opts === "object" && opts !== null, `signal teardown reads an options object, got ${opts === null ? "null" : typeof opts}`);
  if (opts.noSignalHandlers || process.env.RPI_PROXY_NO_SIGNAL_TEARDOWN) return;
  armSignalPolicy({ ...LIFECYCLE_SIGNAL_POLICY, steps: [teardown] });
}

function proxyHandle({ store, runId, networkName, containerName, configDir, teardown, github, githubRw, obsidian, egress }) {
  assert(store !== null, "the handle reports ports from a non-null store");
  assert(store.providers !== null, "the handle reports ports from a store with a providers object");
  assert(typeof store.providers === "object", "the providers value is an object");
  const handle = {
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
  assert(Object.keys(handle.ports).length === Object.keys(store.providers).length, "the handle maps every provider to its port");
  return handle;
}

const INTERNAL_NETWORK_FLAGS = ["--internal", "-o", "com.docker.network.bridge.gateway_mode_ipv4=isolated"];

function networkSubnet(runDocker, network) {
  assert(typeof network === "string" && network.length > 0, `the subnet probe inspects the named network ${JSON.stringify(network)}`);
  const subnet = String(runDocker(["network", "inspect", network, "--format", "{{range .IPAM.Config}}{{if not (eq .Subnet \"\")}}{{.Subnet}} {{end}}{{end}}"])).trim().split(/\s+/).find((s) => /^\d+\.\d+\.\d+\.\d+\//.test(s)) ?? "";
  assert(subnet === "" || /^\d+\.\d+\.\d+\.\d+\//.test(subnet), `a found subnet is an IPv4 CIDR, got ${JSON.stringify(subnet)}`);
  return subnet;
}

function networkGateway(runDocker, network) {
  const subnet = networkSubnet(runDocker, network);
  const m = /^(\d+\.\d+\.\d+)\.\d+\/\d+$/.exec(subnet);
  if (!m) throw new ProxyConfigError(`cannot read the IPv4 subnet of ${network} to probe its gateway (got '${subnet}')`);
  const gateway = `${m[1]}.1`;
  assert(/^\d+\.\d+\.\d+\.\d+$/.test(gateway), `the gateway ${JSON.stringify(gateway)} is a dotted-quad IPv4 address`);
  assert(gateway.startsWith(`${m[1]}.`), `the gateway ${JSON.stringify(gateway)} sits in the network's own subnet ${JSON.stringify(m[1])}`);
  return gateway;
}

async function proveEgress(runDocker, probe, { network, store, teardown, containerName }) {
  assert(store !== null && typeof store === "object" && store.providers !== null && typeof store.providers === "object", `the egress proof reads a store with the providers ${JSON.stringify(Object.keys(store?.providers ?? {}))}`);
  assert(typeof teardown === "function", "a failed egress proof can tear the run down");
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
  assert(typeof networkName === "string", "the run creates a network named by a string");
  assert(networkName.length > 0, `the run creates a named network, never an empty one, got ${JSON.stringify(networkName)}`);
  assert(store !== null, "the config is generated from a non-null store");
  assert(store.providers !== null, "the config is generated from a store with a providers object");
  assert(typeof store.providers === "object", "the providers value is an object");
  const createNetwork = () => {
    assert(typeof runDocker === "function", "the network is created through the docker runner");
    assert(typeof started === "string", "the start stamp label is a string");
    assert(started.length > 0, `the network carries its start stamp label ${JSON.stringify(started)}`);
    return runDocker(["network", "create", ...(internal ? INTERNAL_NETWORK_FLAGS : []), "--label", `${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--label", `${PROXY_LABEL_START}=${started}`, networkName]);
  };
  if (!opts.steward && !opts.gateway) {
    const plain = writeGeneratedConfig(store, keys);
    try {
      createNetwork();
    } catch (e) {
      removeConfigDir(plain.configDir);
      throw e;
    }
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
  assert(typeof opts === "object" && opts !== null, `the lifecycle starts from an options object, got ${opts === null ? "null" : typeof opts}`);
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
  const core = { storeDir, store, networkName, runId, started, internal };
  const rw = await startOptionalSidecar(runDocker, opts, { ...core, teardown }, {
    kind: "rw", enabled: opts.githubRw, noRoute: assertNoGhRwRoute, loadKeys: loadGhRwKeys, start: startGhRwSidecar,
  });
  const obsidian = await startOptionalSidecar(runDocker, opts, { ...core, teardown: async () => {
    await rw?.teardown();
    await teardown();
  } }, {
    kind: "obsidian", enabled: opts.obsidian, noRoute: assertNoObsidianRoute, loadKeys: loadObsidianKeys, start: startObsidianSidecar,
  });
  let egress = null;
  const fullTeardown = async () => {
    assert(typeof teardown === "function", "the full teardown ends at the core teardown");
    assert(!egress || typeof egress.teardown === "function", "a started egress sidecar carries a teardown");
    await egress?.teardown();
    await obsidian?.teardown();
    await rw?.teardown();
    await teardown();
  };
  egress = await startEgressIfAsked(runDocker, opts, { storeDir, store, networkName, runId, started, internal, teardown: fullTeardown });
  installSignalTeardown(fullTeardown, opts);
  await proveEgress(runDocker, opts.egressProbe, { network: networkName, store, teardown: fullTeardown, containerName });
  await proveEgressLog(runDocker, opts, egress, networkName, fullTeardown);
  const handle = proxyHandle({ store, runId, networkName, containerName, configDir, teardown: fullTeardown, github, githubRw: rw, obsidian, egress });
  assert(handle.network === networkName && handle.container === containerName, "the handle names this run's network and container");
  return handle;
}

async function startOptionalSidecar(runDocker, opts, { storeDir, store, networkName, runId, started, internal, teardown }, { kind, enabled, noRoute, loadKeys, start }) {
  assert(typeof opts === "object" && opts !== null, `the ${kind} branch reads an options object, got ${opts === null ? "null" : typeof opts}`);
  assert(typeof teardown === "function", `a failed ${kind} start tears the run down`);
  if (!enabled) {
    noRoute(runDocker, networkName);
    return null;
  }
  try {
    const keys = loadKeys(storeDir);
    if (!keys) return null;
    return await start(runDocker, { storeDir, keys, network: networkName, runId, started, internal, image: store.image });
  } catch (e) {
    await teardown();
    throw e;
  }
}
