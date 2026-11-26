import { join } from "node:path";
import * as nodeFs from "node:fs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

export const CONTAINER_HOST = /^[0-9a-f]{12}$/;
export const OWNER_FILES = /^(owner\.lock|owner-(record|next|publication)-[0-9a-f-]{36}\.(json|tmp))$/;

export function leaseRoot({ home }) {
  return join(home, ".cezar", "cockpit", "runtime", "cockpits");
}

function runningIds(docker) {
  try {
    return docker(["ps", "--no-trunc", "--format", "{{.ID}}"]).split("\n").map((s) => s.trim()).filter(Boolean);
  } catch (err) {
    throw new CezarLaunchError(`cannot tell whether an earlier cockpit still runs (docker ps failed: ${err.message}); start the container runtime, or remove the owner lease under ~/.cezar/cockpit/runtime/cockpits once you have checked`);
  }
}

function leaseHost(fs, slotDir) {
  try {
    const host = JSON.parse(fs.readFileSync(join(slotDir, "owner.lock"), "utf8")).host;
    return typeof host === "string" ? host : "";
  } catch {
    return "";
  }
}

export function clearStaleLeases({ home, docker, fs = nodeFs, log = () => {} }) {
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
  return cleared;
}
