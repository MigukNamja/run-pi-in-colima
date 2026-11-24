import { fileURLToPath } from "node:url";
import { attachmentMounts } from "../../../orchestrator/src/attachments.mjs";
import { assertMountsSafe } from "./runner-mountguard.mjs";

export const STEP_WORKDIR = "/work";
export const STEP_SESSION_DIR = "/sess";
export const STEP_HOME = "/home/agent";
export const STEP_MODELS_PATH = "/opt/vito/models.json";
export const STEP_WRAP_PATH = "/opt/vito/step-wrap.sh";
export const HANDBACK_BUNDLE = "handback.bundle";
const WRAP_HOST_PATH = fileURLToPath(new URL("../step-wrap.sh", import.meta.url));
export const NETWORK_PREFIX = "rpi-proxy-";
export const RUN_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
export const ENV_ALLOWED = ["VITO_AGENT_GATEWAY_URL", "VITO_AGENT_GATEWAY_TOKEN"];
export const PI_FLAGS = ["--mode", "rpc", "--session-dir", STEP_SESSION_DIR, "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-mcp"];

export function stepContainerName(runId) {
  return `vito-step-${runId}`;
}

function refuseUnless(ok, message) {
  if (!ok) throw new Error(message);
}

function checkEnv(env) {
  for (const k of Object.keys(env)) refuseUnless(ENV_ALLOWED.includes(k), `env ${k} is not on the step container's allowlist`);
}

function stepMounts({ cloneDir, sessionDir, modelsJson, attachmentsDir }) {
  return [
    { hostPath: cloneDir, sandboxPath: STEP_WORKDIR },
    { hostPath: sessionDir, sandboxPath: STEP_SESSION_DIR },
    { hostPath: modelsJson, sandboxPath: STEP_MODELS_PATH, readonly: true },
    { hostPath: WRAP_HOST_PATH, sandboxPath: STEP_WRAP_PATH, readonly: true },
    ...attachmentMounts(attachmentsDir),
  ];
}

export function hardeningFlags({ uid, gid }) {
  return [
    "--user", `${uid}:${gid}`, "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--read-only", "--tmpfs", "/tmp", "--tmpfs", `${STEP_HOME}:rw,uid=${uid},gid=${gid},mode=700`,
    "--pids-limit", "512", "--memory", "4g", "--pull=never",
  ];
}

export function buildStepRunArgs(o) {
  refuseUnless(RUN_ID.test(o.runId ?? ""), `run id '${o.runId}' is not container-name safe`);
  refuseUnless(String(o.network ?? "").startsWith(NETWORK_PREFIX), `the step container joins a per-run proxy network (${NETWORK_PREFIX}*), never '${o.network}'`);
  refuseUnless(o.image && Number.isInteger(o.uid) && Number.isInteger(o.gid), "a step container needs an image and the host uid/gid");
  const env = o.env ?? {};
  checkEnv(env);
  const mounts = stepMounts(o);
  assertMountsSafe(mounts, o.hostOnlyPaths ?? []);
  const envFlags = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const volumes = mounts.flatMap((m) => ["-v", `${m.hostPath}:${m.sandboxPath}${m.readonly ? ":ro" : ""}`]);
  return [
    "run", "-i", "--rm", "--name", stepContainerName(o.runId), "--label", `vito.run-id=${o.runId}`, "--label", "vito.role=step",
    "--network", o.network, ...hardeningFlags(o), "-w", STEP_WORKDIR, "-e", `HOME=${STEP_HOME}`,
    "-e", "GIT_CONFIG_COUNT=1", "-e", "GIT_CONFIG_KEY_0=safe.directory", "-e", "GIT_CONFIG_VALUE_0=*",
    ...envFlags, ...volumes, "--entrypoint", "sh", o.image, STEP_WRAP_PATH, ...PI_FLAGS, ...(o.model ? ["--model", o.model] : []), ...(o.resume ? ["--continue"] : []),
  ];
}
