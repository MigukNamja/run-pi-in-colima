import { join } from "node:path";
import { CONTAINER_ALIAS, DOCKER_TMPFS_OPTS, freshContainerName, q } from "./probe.mjs";
import { containerEnv } from "./containerenv.mjs";

function mountFlags(plan) {
  const flags = ["-v", `${plan.root}:${plan.root}`];
  if (plan.scriptsRoot && plan.scriptsRoot !== plan.root) flags.push("-v", `${plan.scriptsRoot}:${plan.scriptsRoot}`);
  if (plan.extraMount) flags.push("-v", `${plan.extraMount}:${plan.extraMount}`);
  if (plan.aliasMount) flags.push("-v", `${plan.root}:${CONTAINER_ALIAS}`);
  for (const shadow of plan.shadows ?? []) {
    flags.push("--tmpfs", `${join(CONTAINER_ALIAS, shadow)}:${DOCKER_TMPFS_OPTS}`);
  }
  return flags;
}

function mapArgv(argv) {
  return argv.map((a, i) => (i === 0 && a === process.execPath ? "node" : a));
}

export function dockerArgv(plan, argv, env, name = plan.containerName) {
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const gid = typeof process.getgid === "function" ? process.getgid() : 0;
  return [
    "docker",
    "run",
    "--rm",
    "--network",
    "none",
    "--user",
    `${uid}:${gid}`,
    "--name",
    name,
    ...containerEnv(plan, env).flags,
    ...mountFlags(plan),
    "-w",
    plan.workdir,
    "--entrypoint",
    "/usr/bin/env",
    plan.image,
    ...mapArgv(argv),
  ];
}

export function wrapArgv(argv, plan, env = process.env, name = freshContainerName()) {
  if (plan.mode === "unshare") {
    return ["unshare", "-n", "sh", "-c", `ip link set lo up 2>/dev/null || true; exec "$@"`, "sh", ...argv];
  }
  if (plan.mode === "docker") {
    return dockerArgv(plan, argv, env, name);
  }
  return [...argv];
}

export function wrapCommandString(command, plan, env = process.env) {
  if (plan.mode === "unshare") {
    return `unshare -n sh -c ${q(`ip link set lo up 2>/dev/null || true; exec "$@"`)} sh ${q(command)}`;
  }
  if (plan.mode === "docker") {
    return dockerArgv(plan, ["bash", "-c", command], env, freshContainerName()).map(q).join(" ");
  }
  return command;
}
