import { dirname, join } from "node:path";
import * as nodeFs from "node:fs";
import { SHA_LABEL } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { imageTag } from "./cezarlaunch-image.mjs";
import { cloneDir } from "./cezarlaunch-clone.mjs";
import { PROXY_BUILD_ARGS, PROXY_IMAGE } from "./cezarlaunch-inputs.mjs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

export const LOCK_NAME = "start.lock";
export const STALE_DIRS = [".seed-", ".take-"];

export function lockDir({ home }) {
  return join(home, ".cache", "run-pi-in-colima", LOCK_NAME);
}

export function acquireStartLock({ home, fs = nodeFs, pid = process.pid, alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } }, log = () => {} }) {
  const dir = lockDir({ home });
  fs.mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  const take = () => {
    fs.mkdirSync(dir);
    fs.writeFileSync(join(dir, "pid"), `${pid}\n`);
    return () => fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    return take();
  } catch (err) {
    if (err?.code !== "EEXIST") throw new CezarLaunchError(`cannot take the start lock ${dir}: ${err.message}`);
    let holder = 0;
    try { holder = Number(fs.readFileSync(join(dir, "pid"), "utf8").trim()); } catch {}
    if (holder && holder !== pid && alive(holder)) throw new CezarLaunchError(`another vito start is running (pid ${holder}); stop it, or remove ${dir} once you have checked`);
    log(`start lock ${dir}: holder pid ${holder || "unknown"} is gone; taking it`);
    fs.rmSync(dir, { recursive: true, force: true });
    try {
      return take();
    } catch {
      throw new CezarLaunchError(`another vito start took the lock ${dir}; retry`);
    }
  }
}

export function sweepWorkDirs({ home, repo, fs = nodeFs, log = () => {} }) {
  const root = cloneDir({ home, repo });
  if (!fs.existsSync(root)) return [];
  const swept = fs.readdirSync(root).filter((name) => STALE_DIRS.some((prefix) => name.startsWith(prefix)));
  for (const name of swept) fs.rmSync(join(root, name), { recursive: true, force: true });
  if (swept.length) log(`swept ${swept.length} stale work dir(s) under ${root}`);
  return swept;
}

export function requireCleanFork({ tree, git }) {
  let porcelain;
  try {
    porcelain = git(["-C", tree, "status", "--porcelain"]);
  } catch (err) {
    throw new CezarLaunchError(`cannot read the fork tree ${tree}: ${err.message}`);
  }
  if (porcelain.trim() !== "") throw new CezarLaunchError(`refusing a dirty fork tree ${tree}: commit or stash the fork first`);
  return tree;
}

export function imageLabel({ docker, tag }) {
  try {
    return docker(["image", "inspect", "--format", `{{index .Config.Labels "${SHA_LABEL}"}}`, tag]).trim();
  } catch {
    return "";
  }
}

export function ensureImage({ docker, sha, tree, build, log = () => {} }) {
  const tag = imageTag(sha);
  const have = imageLabel({ docker, tag });
  if (have === sha) {
    log(`cockpit image ${tag}: sha ${sha}`);
    return tag;
  }
  log(`cockpit image ${tag}: sha ${have || "absent"} -> ${sha}; building`);
  try {
    build({ tree, sha, tag });
  } catch (err) {
    throw new CezarLaunchError(`cockpit image build failed: ${err.message}`);
  }
  const now = imageLabel({ docker, tag });
  if (now !== sha) throw new CezarLaunchError(`built image ${tag} carries sha label ${JSON.stringify(now)}, not ${sha}`);
  log(`cockpit image ${tag}: sha ${now}`);
  return tag;
}

export function ensureProxyImage({ docker, dockerAt = docker, image = PROXY_IMAGE, log = () => {} }) {
  try {
    docker(["image", "inspect", "--format", "{{.Id}}", image]);
    return image;
  } catch {
    log(`proxy image ${image} is absent; building it`);
    try {
      dockerAt(PROXY_BUILD_ARGS);
    } catch (err) {
      throw new CezarLaunchError(`proxy image build failed: ${err.message}`);
    }
    try {
      docker(["image", "inspect", "--format", "{{.Id}}", image]);
    } catch {
      throw new CezarLaunchError(`proxy image build left no ${image}; build it with\ndocker ${PROXY_BUILD_ARGS.join(" ")}`);
    }
    log(`proxy image ${image} built`);
    return image;
  }
}
