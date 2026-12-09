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

const sharedProbes = ({ home }) => [{ dir: reposDir(home), loss: `clones under ${REPOS_TARGET}` }, ...(scratchPresent({ home }) ? [{ dir: scratchDir(home), loss: `handoffs under ${SCRATCH_TARGET}` }] : [])];

function removeStalePublishers({ docker, now }) {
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
  const nets = docker(["network", "ls", "--filter", `label=${PUBLISH_LABEL}`, "--format", "{{.Name}}"]).trim();
  for (const name of nets.split("\n").filter(Boolean)) {
    if (name === pubNetwork) continue;
    if (docker(["network", "inspect", name, "--format", "{{len .Containers}}"]).trim() !== "0") continue;
    try { docker(["network", "rm", name]); } catch (e) { if (!/in use|not found/i.test(e.message)) throw e; }
  }
}

function prunePublish({ docker, pubNetwork, port, now = Date.now() }) {
  const running = removeStalePublishers({ docker, now });
  if (running.length) {
    throw new CezarLaunchError(`127.0.0.1:${port} is still held by ${running.join(", ")} from an earlier launch: remove it with docker rm -f ${running.join(" ")}`);
  }
  removeEmptyNetworks({ docker, pubNetwork });
}

function startPublish({ docker, tag, name, runId, pubNetwork, runNetwork, target, port }) {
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
  return armSignalPolicy({ ...LAUNCH_SIGNAL_POLICY, steps: [() => requestTeardown({ docker, names, networks })] });
}

function removeQuietly({ docker, names, networks = [] }) {
  removeContainers({ docker, names });
  for (const network of networks) removeNetwork({ docker, network });
}

const noWait = () => {};

function requestTeardown({ docker, names, networks }) {
  const gone = removeContainers({ docker, names, timeoutMs: 0 });
  for (const network of networks) removeNetwork({ docker, network, sleep: noWait });
  if (!gone) process.stderr.write(`vito: ${names.join(", ")} may still be going: docker was asked to remove them, and this handler is not waiting for them\n`);
}

export async function launchContainer({ sha, argv, runId, docker, withProxyCa, proxyOptions, home, forbidden, readdir, readFile, vitoRoot, cloneDir, cloneTarget, gitConfig, web = false, tailnet = false, port = COCKPIT_PORT, attach, renderModels = renderPiAgent, fs }) {
  const tag = requireImage({ docker, sha });
  const mounts = [...dataMounts({ home, forbidden }), ...reposMounts({ home, forbidden, ...(fs ? { fs } : {}) }), ...scratchMounts({ home, forbidden }), ...skillsMounts({ home, forbidden })];
  verifyShared({ docker, tag, probes: sharedProbes({ home }), ...(fs ? { fs } : {}) });
  runExport({ docker, tag, home, readdir, readFile });
  const resolved = typeof proxyOptions === "function" ? await proxyOptions() : proxyOptions;
  writePiAuth({ home, grants: resolved.grants });
  renderModels({ home, vitoRoot, grants: resolved.grants, web, notice: (m) => process.stderr.write(`vito: ${m}\n`) });
  writeGhConfig({ home, grants: resolved.grants, notice: (m) => process.stderr.write(`vito: ${m}\n`) });
  const pubNetwork = `vito-pub-${runId}`;
  const name = `vito-cezar-${runId}`;
  const publishName = `vito-cezar-pub-${runId}`;
  const disarm = armSignalCleanup({ docker, names: [name, publishName], networks: [pubNetwork] });
  return withProxyCa({ runId, ...resolved }, async (handle) => {
    const { network, env, sandboxMount } = handle;
    if (cloneDir) runRepoSetup({ docker, tag, handle, vitoRoot, cloneDir, cloneTarget });
    prunePublish({ docker, pubNetwork, port });
    docker(["network", "create", "--label", `${PUBLISH_LABEL}=${runId}`, pubNetwork]);
    try {
      const id = docker(createArgs({ name, tag, network, proxyEnv: env, caMount: sandboxMount, dataMounts: mounts, cloneDir, cloneTarget, gitConfig, embedForward: handle.embedRoute?.forward, systemOneForward: handle.systemOneRoute?.forward, web, tailnet, argv })).trim();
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

export async function launch({ platform, inSandbox, requested, ...rest }) {
  const mode = decideMode({ platform, inSandbox, requested });
  return mode === "bare" ? { mode } : { mode, out: await launchContainer(rest) };
}
