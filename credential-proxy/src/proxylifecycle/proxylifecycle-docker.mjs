import { spawnSync } from "node:child_process";
import { PROXY_LABEL, PROXY_LABEL_STAGE, PROXY_LABEL_START, REAP_MIN_AGE_MS, STATE_PROBE_FMT, ProxyConfigError } from "./proxylifecycle-shared.mjs";

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dockerCliError(args, result, binary) {
  const detail = binary ? (result.stderr || Buffer.alloc(0)).toString("utf8") : (result.stderr || result.stdout || "").trim();
  const err = new ProxyConfigError(`docker ${args[0]} failed: ${detail}`);
  err.dockerArgs = args;
  return err;
}

export function dockerCli(args) {
  const binary = args[0] === "cp" && args[args.length - 1] === "-";
  const r = spawnSync("docker", args, binary ? {} : { encoding: "utf8" });
  if (r.status !== 0) throw dockerCliError(args, r, binary);
  return binary ? r.stdout.toString("latin1") : (r.stdout ?? "");
}

export function dockerOut(runDocker, args) {
  try {
    return runDocker(args);
  } catch (e) {
    return "";
  }
}

function labelValue(runDocker, inspectArgs, labelPath, label) {
  const out = dockerOut(runDocker, [...inspectArgs, "--format", `{{index ${labelPath} "${label}"}}`]).trim();
  if (out === "") return Number.NaN;
  const n = Number(out);
  return Number.isFinite(n) ? n : Number.NaN;
}

function reapAgePassed(runDocker, inspectArgs, labelPath, now, minAgeMs) {
  const started = labelValue(runDocker, inspectArgs, labelPath, PROXY_LABEL_START);
  return Number.isFinite(started) && now / 1000 - started >= minAgeMs / 1000;
}

function reapedContainerIds(runDocker, now, minAgeMs) {
  const ps = dockerOut(runDocker, ["ps", "-a", "--filter", `label=${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--format", "{{.ID}}|{{.State}}"]);
  const removed = [];
  for (const line of ps.split("\n")) {
    if (!line.trim()) continue;
    const [id, state] = line.split("|");
    if (state === "running") continue;
    if (!reapAgePassed(runDocker, ["inspect", id], ".Config.Labels", now, minAgeMs)) continue;
    try {
      runDocker(["rm", "-f", id]);
      removed.push(id);
    } catch {
    }
  }
  return removed;
}

function reapEmptyNetworks(runDocker, now, minAgeMs) {
  const nets = dockerOut(runDocker, ["network", "ls", "--filter", `label=${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--format", "{{.Name}}"]);
  const removed = [];
  for (const name of nets.split("\n")) {
    if (!name.trim()) continue;
    if (!reapAgePassed(runDocker, ["network", "inspect", name], ".Labels", now, minAgeMs)) continue;
    const members = dockerOut(runDocker, ["network", "inspect", name, "--format", "{{len .Containers}}"]).trim();
    if (members !== "0") continue;
    try {
      runDocker(["network", "rm", name]);
      removed.push(name);
    } catch {
    }
  }
  return removed;
}

export function reapOrphans(opts = {}) {
  const runDocker = opts.docker ?? dockerCli;
  const minAgeMs = opts.minAgeMs ?? REAP_MIN_AGE_MS;
  const now = Date.now();
  return {
    containers: reapedContainerIds(runDocker, now, minAgeMs),
    networks: reapEmptyNetworks(runDocker, now, minAgeMs),
  };
}

export async function waitUntilRunning(runDocker, containerName, attempts = 6) {
  for (let i = 0; i < attempts; i++) {
    const state = dockerOut(runDocker, ["inspect", "-f", "{{.State.Running}}", containerName]).trim();
    if (state === "true") return;
    await sleep(500);
  }
  const state = dockerOut(runDocker, ["inspect", "-f", STATE_PROBE_FMT, containerName]).trim();
  const logs = dockerOut(runDocker, ["logs", containerName]);
  return { state, logs };
}
