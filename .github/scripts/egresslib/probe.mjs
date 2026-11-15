import { existsSync } from "node:fs";
import { join } from "node:path";

export const MARKER_ENV = "RPI_EGRESS_DENIED_NS";
export const OPTOUT_ENV = "RPI_TEST_EGRESS";
export const AFK_IMAGE = "sandcastle:run-pi-in-colima-afk";
export const INT_IMAGE = "sandcastle:run-pi-in-colima";
export const CONTAINER_ALIAS = "/home/agent/workspace";
export const CONTAINER_NAME_PREFIX = "sandcastle-egress-";
let containerSeq = 0;
export const DOCKER_TMPFS_OPTS = "rw,noexec,nosuid,size=1073741824,mode=1777";
export const PROBE_TIMEOUT_MS = 10000;
export const MANIFEST = "domains.json";

export function q(s) {
  return `'${String(s).replaceAll("'", `'\\''`)}'`;
}

export function secretSafeKey(key) {
  return !/token|secret|password|credential|api[-_]?key|^aws_|_key$/i.test(key);
}

export function boundedSpawnSync(deps, argv, opts = {}) {
  return deps.spawnSync(argv[0], argv.slice(1), {
    encoding: "utf8",
    timeout: opts.timeoutMs ?? PROBE_TIMEOUT_MS,
    ...opts.spawn,
  });
}

function gitField(deps, args, cwd) {
  const r = boundedSpawnSync(deps, ["git", ...args], { spawn: { cwd } });
  return r.status === 0 ? r.stdout.trim() : null;
}

function unshareProbeErr(deps) {
  const r = boundedSpawnSync(deps, ["unshare", "-n", "sh", "-c", "ip link set lo up"]);
  if (r.error) return `${r.error.code ?? ""} ${r.error.message}`.trim();
  if (r.status !== 0) return `exited ${r.status}${r.stderr ? `: ${String(r.stderr).trim().split("\n")[0]}` : ""}`;
  return null;
}

function dockerProbeErr(deps) {
  const r = boundedSpawnSync(deps, ["docker", "version", "--format", "{{.Server.Version}}"]);
  if (r.error) return `${r.error.code ?? ""} ${r.error.message}`.trim();
  if (r.status !== 0) return `exited ${r.status}${r.stderr ? `: ${String(r.stderr).trim().split("\n")[0]}` : ""}`;
  return null;
}

function imageProbeErr(deps, image) {
  const r = boundedSpawnSync(deps, ["docker", "image", "inspect", image]);
  if (r.error) return `${r.error.code ?? ""} ${r.error.message}`.trim();
  if (r.status !== 0) return `not present locally`;
  return null;
}

function pickImage(deps) {
  return [AFK_IMAGE, INT_IMAGE].find((image) => imageProbeErr(deps, image) === null) ?? null;
}

function containerPlatform(deps) {
  const r = boundedSpawnSync(deps, ["docker", "version", "--format", "{{.Server.Arch}}"]);
  if (r.status !== 0) return null;
  const arch = String(r.stdout).trim();
  return arch === "arm64" || arch === "aarch64" ? "linux-arm64" : arch === "amd64" || arch === "x86_64" ? "linux-x64" : null;
}

export function servedShadows(root, readManifest) {
  let manifest;
  try {
    manifest = JSON.parse(readManifest(join(root, MANIFEST)));
  } catch {
    return [];
  }
  const seen = new Set();
  for (const domain of manifest.domains ?? []) {
    for (const need of domain.requires ?? []) {
      if (need && typeof need.path === "string" && need.path && need.servedBy) seen.add(need.path);
    }
  }
  return [...seen].sort();
}

export function freshContainerName() {
  return `${CONTAINER_NAME_PREFIX}${process.pid}-${(++containerSeq & 0xffff).toString(16).padStart(4, "0")}`;
}

function mountVisibilityErr(deps, image, root) {
  const r = boundedSpawnSync(deps, [
    "docker",
    "run",
    "--rm",
    "--network",
    "none",
    "-v",
    `${root}:${CONTAINER_ALIAS}`,
    "-w",
    CONTAINER_ALIAS,
    "--entrypoint",
    "/usr/bin/env",
    image,
    "sh",
    "-c",
    `test -e ${CONTAINER_ALIAS}/.git`,
  ]);
  if (r.error) return `${r.error.code ?? ""} ${r.error.message}`.trim();
  if (r.status !== 0) return `the tree at ${root} is not visible inside the container — the bind mount came up empty`;
  return null;
}

export function containerOwnerPid(name) {
  const m = String(name).match(new RegExp(`^${CONTAINER_NAME_PREFIX}(\\d+)-`));
  return m ? Number(m[1]) : null;
}

export function ownerAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== "ESRCH";
  }
}

export function reapableNames(names, ownPid = process.pid, alive = ownerAlive) {
  const stale = [];
  for (const name of names) {
    const pid = containerOwnerPid(name);
    if (pid === null) continue;
    if (pid !== ownPid && alive(pid)) continue;
    stale.push(name);
  }
  return stale;
}

export function reaperOk(deps) {
  const ps = boundedSpawnSync(deps, ["docker", "ps", "-a", "--filter", `name=${CONTAINER_NAME_PREFIX}`, "--format", "{{.Names}}"]);
  if (ps.status !== 0 || !ps.stdout.trim()) return false;
  for (const name of reapableNames(ps.stdout.trim().split("\n"))) {
    boundedSpawnSync(deps, ["docker", "rm", "-f", name]);
  }
  return true;
}

export { gitField, unshareProbeErr, dockerProbeErr, imageProbeErr, pickImage, containerPlatform, mountVisibilityErr };
