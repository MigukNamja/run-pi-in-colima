import assert from "node:assert/strict";
import { resolve } from "node:path";
import { COCKPIT_PORT, EXPORT_ENV, EXPORT_PATH, FORWARDER_ENTRY, HOSTED_MARKER_ENV, SPLASH_FORWARD_ENV, SEARXNG_FORWARD_ENV, SYSTEMONE_FORWARD_ENV } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { CONTAINER_UID, DATA_TARGET, GH_CONFIG_DIR, PI_AGENT_DIR, PI_EXTRA_TOOLS, PUBLISH_LABEL, PUBLISH_LABEL_START, WEB_EXTRA_TOOLS } from "./cezarlaunch-shared.mjs";

export function createArgs({ name, tag, network, proxyEnv, caMount, dataMounts, cloneDir, cloneTarget, gitConfig, embedForward, systemOneForward, splashForward, searchForward, web = false, tailnet = false, argv = [] }) {
  assert(typeof name === "string", `createArgs names the container ${JSON.stringify(name)}, and launchContainer starts, inspects and removes the container by that name`);
  assert(Array.isArray(dataMounts), `createArgs mounts ${JSON.stringify(dataMounts)} into the cockpit, and every caller hands it the -v source list the mounts module built`);
  const env = Object.entries({ ...proxyEnv, ...(gitConfig ? { GIT_CONFIG_PARAMETERS: gitConfig } : {}), CEZ_HOME: DATA_TARGET, ...(embedForward ? { CEZ_EMBED_FORWARD: embedForward } : {}), ...(systemOneForward ? { [SYSTEMONE_FORWARD_ENV]: systemOneForward } : {}), ...(splashForward ? { [SPLASH_FORWARD_ENV]: splashForward } : {}), ...(searchForward ? { [SEARXNG_FORWARD_ENV]: searchForward } : {}), ...(cloneDir ? { VITO_WORK_DIR: cloneTarget } : {}), PI_CODING_AGENT_DIR: PI_AGENT_DIR, CEZ_PI_EXTRA_TOOLS: web ? `${PI_EXTRA_TOOLS},${WEB_EXTRA_TOOLS}` : PI_EXTRA_TOOLS, CEZ_PI_PROJECT_EXTENSIONS: "1", GH_CONFIG_DIR, [EXPORT_ENV]: EXPORT_PATH, ...(tailnet ? { [HOSTED_MARKER_ENV]: "1", CEZ_REMOTE: "1", CEZ_TERMINAL: "1" } : {}) }).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const args = [
    "create", "--name", name, "--network", network, "--init",
    "--user", String(CONTAINER_UID),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:mode=1777,size=1g",
    "--tmpfs", `${DATA_TARGET}/tmp:exec,mode=0700,uid=${CONTAINER_UID},size=24g`,
    ...env,
    "-v", caMount,
    ...dataMounts.flatMap((m) => ["-v", m]),
    ...(cloneDir ? ["-v", `${resolve(cloneDir)}:${cloneTarget}:rw`, "-w", cloneTarget] : []),
    tag, ...argv,
  ];
  assert(args.indexOf(tag) > 0, `createArgs assembled ${JSON.stringify(args)} and the image ${JSON.stringify(tag)} is nowhere in it, so docker would start from an argv with no image name`);
  return args;
}

export function publishArgs({ name, tag, network, target, runId, port = COCKPIT_PORT, started = Math.floor(Date.now() / 1000) }) {
  assert(Number.isInteger(port), `publishArgs publishes port ${JSON.stringify(port)}, and the -p mapping and the forwarder's --target both read this one integer port`);
  assert(typeof target === "string", `publishArgs forwards to the container ${JSON.stringify(target)}, and startPublish hands it the cockpit container's own name`);
  return [
    "create", "--name", name, "--network", network,
    "-p", `127.0.0.1:${port}:${port}`,
    "--init",
    "--label", `${PUBLISH_LABEL}=${runId}`,
    "--label", `${PUBLISH_LABEL_START}=${started}`,
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:mode=1777,size=16m",
    "--entrypoint", "node",
    tag, FORWARDER_ENTRY, "--listen", "0.0.0.0", "--target", `${target}:${port}`,
  ];
}
