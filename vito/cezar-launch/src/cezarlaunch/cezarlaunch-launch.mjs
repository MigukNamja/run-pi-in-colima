import assert from "node:assert/strict";
import { removeContainers, removeNetwork } from "../../../credential-proxy/src/vitoproxy/vitoproxy-teardown.mjs";
import { requireImage } from "./cezarlaunch-image.mjs";
import { createArgs, publishArgs } from "./cezarlaunch-args.mjs";
import { dataMounts, reposDir, reposMounts, scratchDir, scratchMounts, scratchPresent, skillsMounts } from "./cezarlaunch-mounts.mjs";
import { verifyShared } from "./cezarlaunch-share.mjs";
import { runExport } from "./cezarlaunch-export.mjs";
import { decideMode } from "./cezarlaunch-mode.mjs";
import { runRepoSetup } from "./cezarlaunch-setup.mjs";
import { writeGhConfig, writePiAuth } from "./cezarlaunch-piauth.mjs";
import { renderPiAgent } from "./cezarlaunch-models.mjs";
import { COCKPIT_PORT } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { armSignalPolicy } from "../../../../afk-run/src/signalpolicy.mjs";
import { CezarLaunchError, PUBLISH_LABEL, PUBLISH_LABEL_START, PUBLISH_MIN_AGE_MS, REPOS_TARGET, SCRATCH_TARGET } from "./cezarlaunch-shared.mjs";

const sharedProbes = ({ home }) => {
  assert(typeof home === "string", `sharedProbes probes the shared directories of ${JSON.stringify(home)}, and the launcher hands it the home the mounts are cut from`);
  const probes = [{ dir: reposDir(home), loss: `clones under ${REPOS_TARGET}` }, ...(scratchPresent({ home }) ? [{ dir: scratchDir(home), loss: `handoffs under ${SCRATCH_TARGET}` }] : [])];
  assert(probes.every((p) => p.dir === reposDir(home) || p.dir === scratchDir(home)), `sharedProbes answered ${JSON.stringify(probes.map((p) => p.dir))}, and the guard below only knows how to refuse a launch over one of these two`);
  return probes;
};

function removeStalePublishers({ docker, now }) {
  assert(typeof docker === "function", `removeStalePublishers lists the publishers through ${typeof docker}, and prunePublish hands it the runner that talks to the daemon`);
  assert(Number.isFinite(now), `removeStalePublishers measured the publishers against ${JSON.stringify(now)}, and one younger than the minimum age is still a launch this process may be waiting on`);
  const listed = docker(["ps", "-a", "--filter", `label=${PUBLISH_LABEL}`, "--format", "{{.ID}}|{{.State}}"]).trim();
  const running = [];
  for (const line of listed.split("\n").filter(Boolean)) {
    const [id, state] = line.split("|");
    if (state === "running") { running.push(id); continue; }
    const started = Number(docker(["inspect", id, "--format", `{{index .Config.Labels "${PUBLISH_LABEL_START}"}}`]).trim());
    if (!Number.isFinite(started) || now / 1000 - started < PUBLISH_MIN_AGE_MS / 1000) continue;
    docker(["rm", "-f", id]);
  }
  return running;
}

function removeEmptyNetworks({ docker, pubNetwork }) {
  assert(typeof docker === "function", `removeEmptyNetworks sweeps the published networks through ${typeof docker}, and prunePublish hands it the runner that talks to the daemon`);
  const nets = docker(["network", "ls", "--filter", `label=${PUBLISH_LABEL}`, "--format", "{{.Name}}"]).trim();
  assert(typeof pubNetwork === "string", `removeEmptyNetworks keeps ${JSON.stringify(pubNetwork)}, and the network this launch is about to create is the one it must not sweep`);
  for (const name of nets.split("\n").filter(Boolean)) {
    if (name === pubNetwork) continue;
    if (docker(["network", "inspect", name, "--format", "{{len .Containers}}"]).trim() !== "0") continue;
    try { docker(["network", "rm", name]); } catch (e) { if (!/in use|not found/i.test(e.message)) throw e; }
  }
}

function prunePublish({ docker, pubNetwork, port, now = Date.now() }) {
  assert(typeof docker === "function", `prunePublish clears the way for the cockpit through ${typeof docker}, and the caller hands it the runner that talks to the daemon`);
  assert(Number.isInteger(port) && port > 0, `prunePublish makes room for the cockpit on port ${JSON.stringify(port)}, and a publisher still holding that port is the only thing it refuses the launch over`);
  const running = removeStalePublishers({ docker, now });
  if (running.length) {
    throw new CezarLaunchError(`127.0.0.1:${port} is still held by ${running.join(", ")} from an earlier launch: remove it with docker rm -f ${running.join(" ")}`);
  }
  removeEmptyNetworks({ docker, pubNetwork });
}

function startPublish({ docker, tag, name, runId, pubNetwork, runNetwork, target, port }) {
  assert(typeof docker === "function", `startPublish opens the cockpit through ${typeof docker}, and launchContainer hands it the runner that talks to the daemon`);
  assert(typeof name === "string", `startPublish opens ${JSON.stringify(name)} for the cockpit, and the forward is bound to that one container`);
  docker(publishArgs({ name, tag, network: pubNetwork, target, runId, port }));
  docker(["start", name]);
  if (docker(["inspect", name, "--format", "{{.State.Running}}"]).trim() !== "true") {
    throw new CezarLaunchError(`the publish container ${name} is not running: the image ${tag} predates ${COCKPIT_PORT}'s forwarder, so rebuild it before the cockpit can be opened`);
  }
  docker(["network", "connect", runNetwork, name]);
}

export const LAUNCH_SIGNAL_POLICY = Object.freeze({
  signals: Object.freeze(["SIGINT", "SIGTERM", "SIGHUP"]),
  once: true,
  disarm: true,
  deferred: false,
  reraise: "last",
  exitCodes: Object.freeze({}),
});

function armSignalCleanup({ docker, names, networks }) {
  assert(Array.isArray(names), `armSignalCleanup tears down ${JSON.stringify(names)} when the launch is signalled, and the containers have to go even when the cockpit never attached`);
  assert(Array.isArray(networks), `armSignalCleanup tears down ${JSON.stringify(networks)} when the launch is signalled, and the published network is the one the next launch refuses to find`);
  return armSignalPolicy({ ...LAUNCH_SIGNAL_POLICY, steps: [() => requestTeardown({ docker, names, networks })] });
}

function removeQuietly({ docker, names, networks = [] }) {
  assert(typeof docker === "function", `removeQuietly removes the launch's containers through ${typeof docker}, and the caller hands it the runner that talks to the daemon`);
  assert(Array.isArray(networks), `removeQuietly removes ${JSON.stringify(networks)} after the containers, and a published network the launch left behind blocks the next one`);
  removeContainers({ docker, names });
  for (const network of networks) removeNetwork({ docker, network });
}

const noWait = (ms) => {
  assert(Number.isFinite(ms) && ms > 0, `noWait was asked for ${JSON.stringify(ms)} milliseconds of waiting, and the teardown's poll interval is always a positive number`);
  const waited = 0;
  assert(waited < ms, `noWait returns ${JSON.stringify(waited)} where the teardown asked for ${JSON.stringify(ms)}, and a handler that blocks on docker is one the signal can fire twice`);
  return waited;
};

function requestTeardown({ docker, names, networks }) {
  assert(Array.isArray(names), `requestTeardown removes ${JSON.stringify(names)} from inside the signal handler, and a container left running keeps the port the next launch needs`);
  assert(Array.isArray(networks), `requestTeardown removes ${JSON.stringify(networks)} after the containers, and a published network left behind is refused by the next launch`);
  const gone = removeContainers({ docker, names, timeoutMs: 0 });
  for (const network of networks) removeNetwork({ docker, network, sleep: noWait });
  if (!gone) process.stderr.write(`vito: ${names.join(", ")} may still be going: docker was asked to remove them, and this handler is not waiting for them\n`);
}

export async function launchContainer({ sha, argv, runId, docker, withProxyCa, proxyOptions, home, forbidden, readdir, readFile, vitoRoot, cloneDir, cloneTarget, gitConfig, web = false, tailnet = false, port = COCKPIT_PORT, attach, renderModels = renderPiAgent, fs, now = Date.now() }) {
  assert(typeof docker === "function", `launchContainer starts the cockpit through ${typeof docker}, and the caller hands it the runner that talks to the daemon`);
  assert(typeof withProxyCa === "function", `launchContainer runs behind ${typeof withProxyCa}, and the credential proxy has to carry the run before the cockpit is created`);
  const tag = requireImage({ docker, sha });
  const mounts = [...dataMounts({ home, forbidden }), ...reposMounts({ home, forbidden, ...(fs ? { fs } : {}) }), ...scratchMounts({ home, forbidden }), ...skillsMounts({ home, forbidden })];
  verifyShared({ docker, tag, probes: sharedProbes({ home }), ...(fs ? { fs } : {}) });
  runExport({ docker, tag, home, readdir, readFile });
  const resolved = typeof proxyOptions === "function" ? await proxyOptions() : proxyOptions;
  writePiAuth({ home, grants: resolved.grants });
  renderModels({ home, vitoRoot, grants: resolved.grants, web, splash: resolved.splash, search: resolved.search, notify: (m) => process.stderr.write(`vito: ${m}\n`) });
  writeGhConfig({ home, grants: resolved.grants, notify: (m) => process.stderr.write(`vito: ${m}\n`) });
  const pubNetwork = `vito-pub-${runId}`;
  const name = `vito-cezar-${runId}`;
  const publishName = `vito-cezar-pub-${runId}`;
  const disarm = armSignalCleanup({ docker, names: [name, publishName], networks: [pubNetwork] });
  return withProxyCa({ runId, ...resolved }, async (handle) => {
    const { network, env, sandboxMount } = handle;
    if (cloneDir) runRepoSetup({ docker, tag, handle, vitoRoot, cloneDir, cloneTarget });
    prunePublish({ docker, pubNetwork, port, now });
    docker(["network", "create", "--label", `${PUBLISH_LABEL}=${runId}`, pubNetwork]);
    try {
      const id = docker(createArgs({ name, tag, network, proxyEnv: env, caMount: sandboxMount, dataMounts: mounts, cloneDir, cloneTarget, gitConfig, embedForward: handle.embedRoute?.forward, systemOneForward: handle.systemOneRoute?.forward, splashForward: handle.splashRoute?.forward, searchForward: handle.searchRoute?.forward, web, tailnet, argv })).trim();
      try {
        docker(["start", id]);
        startPublish({ docker, tag, name: publishName, runId, pubNetwork, runNetwork: network, target: name, port });
        try {
          return await (attach ? attach(id) : docker(["attach", id]));
        } catch (err) {
          let tail = "";
          try { tail = docker(["logs", "--tail", "40", id]); } catch { tail = "(no logs)"; }
          throw new CezarLaunchError(`the cockpit ${name} stopped: ${err.message}\n${tail}`);
        }
      } finally {
        removeContainers({ docker, names: [id, publishName] });
      }
    } finally {
      removeQuietly({ docker, names: [], networks: [pubNetwork] });
    }
  }).finally(disarm);
}

export async function launchCockpit({ platform, inSandbox, requested, ...rest }) {
  assert(typeof platform === "string", `launchCockpit starts the ${JSON.stringify(platform)} cockpit, and the caller hands it the platform it detected`);
  const mode = decideMode({ platform, inSandbox, requested });
  const out = mode === "bare" ? { mode } : { mode, out: await launchContainer(rest) };
  assert(out.mode === mode, `launchCockpit answered ${JSON.stringify(out.mode)}, and the caller reads the mode the decision made out of that one object`);
  return out;
}
