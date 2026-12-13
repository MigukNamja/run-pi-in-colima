import assert from "node:assert/strict";
import { join } from "node:path";
import * as nodeFs from "node:fs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

export const CONTAINER_HOST = /^[0-9a-f]{12}$/;
export const OWNER_FILES = /^(owner\.lock|owner-(record|next|publication)-[0-9a-f-]{36}\.(json|tmp))$/;

export function leaseRoot({ home }) {
  assert(typeof home === "string", `leaseRoot looks under ${JSON.stringify(home)}, and every caller passes the home whose runtime directory holds the leases`);
  const dir = join(home, ".cezar", "cockpit", "runtime", "cockpits");
  assert(dir.endsWith(join("cockpit", "runtime", "cockpits")), `leaseRoot answered ${dir}, and the lease files it names are only ever cleared from that one directory`);
  return dir;
}

function runningIds(docker) {
  assert(typeof docker === "function", `runningIds asks ${typeof docker} which containers are still up, and clearStaleLeases hands it the runner that talks to the daemon`);
  try {
    const ids = docker(["ps", "--no-trunc", "--format", "{{.ID}}"]).split("\n").map((s) => s.trim()).filter(Boolean);
    assert(ids.every((id) => /^[0-9a-f]{12,64}$/.test(id)), `runningIds got ${JSON.stringify(ids)} back from the daemon, and a lease is only cleared when the holder is matched as a container id prefix`);
    return ids;
  } catch (err) {
    throw new CezarLaunchError(`cannot tell whether an earlier cockpit still runs (docker ps failed: ${err.message}); start the container runtime, or remove the owner lease under ~/.cezar/cockpit/runtime/cockpits once you have checked`);
  }
}

function leaseHost(fs, slotDir) {
  assert(typeof slotDir === "string", `leaseHost reads the owner lock of ${JSON.stringify(slotDir)}, and clearStaleLeases hands it every lease directory it listed`);
  try {
    const host = JSON.parse(fs.readFileSync(join(slotDir, "owner.lock"), "utf8")).host;
    assert(host === undefined || host === null || typeof host === "string", `leaseHost read ${JSON.stringify(host)} out of the owner lock in ${slotDir}, and only a string container id is ever compared against the running containers`);
    return typeof host === "string" ? host : "";
  } catch {
    return "";
  }
}

export function clearStaleLeases({ home, docker, fs = nodeFs, log = () => {} }) {
  assert(typeof fs.existsSync === "function", `clearStaleLeases asks ${typeof fs.existsSync} whether a lease directory exists, and its caller hands it the filesystem of the host the cockpit runs on`);
  const root = leaseRoot({ home });
  if (!fs.existsSync(root)) return [];
  const slots = fs.readdirSync(root).map((name) => join(root, name)).filter((dir) => fs.existsSync(join(dir, "owner.lock")));
  if (!slots.length) return [];
  const running = runningIds(docker);
  const cleared = [];
  for (const dir of slots) {
    const host = leaseHost(fs, dir);
    if (!CONTAINER_HOST.test(host)) {
      log(`lease ${dir}: owner host ${JSON.stringify(host)} is not a container id; left alone`);
      continue;
    }
    if (running.some((id) => id.startsWith(host))) {
      log(`lease ${dir}: container ${host} still runs; left alone`);
      continue;
    }
    for (const name of fs.readdirSync(dir).filter((n) => OWNER_FILES.test(n))) fs.rmSync(join(dir, name), { force: true });
    log(`lease ${dir}: container ${host} is gone; cleared the stale owner lease`);
    cleared.push(dir);
  }
  assert(cleared.every((dir) => dir.startsWith(root)), `clearStaleLeases cleared ${JSON.stringify(cleared)}, and a directory outside the lease root would have had its owner files removed from somewhere else`);
  return cleared;
}
