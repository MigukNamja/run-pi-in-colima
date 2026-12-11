import { dirname, join } from "node:path";
import * as nodeFs from "node:fs";
import { SHA_LABEL, SOURCES_LABEL } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { imageTag } from "./cezarlaunch-image.mjs";
import { cloneDir } from "./cezarlaunch-clone.mjs";
import { PROXY_IMAGE, PROXY_SOURCES_LABEL, proxyBuildArgs, proxySourcesDigest } from "./cezarlaunch-inputs.mjs";
import { sourcesDigest } from "../../../cezar-image/src/cezarimage/cezarimage-sources.mjs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

export const LOCK_NAME = "start.lock";
export const STALE_DIRS = [".seed-", ".take-"];
export const LOCK_GRACE_MS = 5000;

export function lockDir({ home }) {
  return join(home, ".cache", "run-pi-in-colima", LOCK_NAME);
}

export function acquireStartLock({ home, fs = nodeFs, pid = process.pid, alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } }, log = () => {}, now = Date.now() }) {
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
    const holder = holderPid({ dir, fs });
    refuseStrangerLock({ dir, fs, holder, pid, alive, now });
    log(`start lock ${dir}: holder pid ${holder || "unknown"} is gone; taking it`);
    fs.rmSync(dir, { recursive: true, force: true });
    try {
      return take();
    } catch {
      throw new CezarLaunchError(`another vito start took the lock ${dir}; retry`);
    }
  }
}

function holderPid({ dir, fs }) {
  try { return Number(fs.readFileSync(join(dir, "pid"), "utf8").trim()); } catch { return 0; }
}

function refuseStrangerLock({ dir, fs, holder, pid, alive, now }) {
  if (holder && holder !== pid && alive(holder)) throw new CezarLaunchError(`another vito start is running (pid ${holder}); stop it, or remove ${dir} once you have checked`);
  const ageMs = ageOfLock({ dir, fs, now });
  if (!holder && ageMs < LOCK_GRACE_MS) throw new CezarLaunchError(`the start lock ${dir} has no holder pid and is only ${Math.round(ageMs / 100) / 10}s old: another vito start is taking it, retry`);
}

function ageOfLock({ dir, fs, now }) {
  const stat = fs.statSync(dir, { throwIfNoEntry: false });
  return stat ? now - stat.mtimeMs : Infinity;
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

export function imageLabel({ docker, tag, label = SHA_LABEL }) {
  try {
    return docker(["image", "inspect", "--format", `{{index .Config.Labels "${label}"}}`, tag]).trim();
  } catch {
    return "";
  }
}

function describeStale({ have, haveSources, sha, sources }) {
  if (have !== sha) return `sha ${have || "absent"} -> ${sha}`;
  return `sources ${haveSources || "unlabelled"} -> ${sources}`;
}

export function ensureImage({ docker, sha, tree, build, sources = sourcesDigest(), log = () => {} }) {
  const tag = imageTag(sha);
  const have = imageLabel({ docker, tag });
  const haveSources = have === sha ? imageLabel({ docker, tag, label: SOURCES_LABEL }) : "";
  if (have === sha && haveSources === sources) {
    log(`cockpit image ${tag}: sha ${sha}`);
    return tag;
  }
  log(`cockpit image ${tag}: ${describeStale({ have, haveSources, sha, sources })}; building`);
  try {
    build({ tree, sha, tag });
  } catch (err) {
    throw new CezarLaunchError(`cockpit image build failed: ${err.message}`);
  }
  const now = imageLabel({ docker, tag });
  if (now !== sha) throw new CezarLaunchError(`built image ${tag} carries sha label ${JSON.stringify(now)}, not ${sha}`);
  const nowSources = imageLabel({ docker, tag, label: SOURCES_LABEL });
  if (nowSources !== sources) throw new CezarLaunchError(`built image ${tag} carries sources label ${JSON.stringify(nowSources)}, not ${sources}; the cockpit image sources changed during the build`);
  log(`cockpit image ${tag}: sha ${now}`);
  return tag;
}

export function ensureProxyImage({ docker, dockerAt = docker, image = PROXY_IMAGE, sources = proxySourcesDigest(), log = () => {} }) {
  const label = () => {
    try {
      return docker(["image", "inspect", "--format", `{{index .Config.Labels "${PROXY_SOURCES_LABEL}"}}`, image]).trim();
    } catch {
      return null;
    }
  };
  const have = label();
  if (have === sources) return image;
  const args = proxyBuildArgs(sources);
  log(`proxy image ${image}: sources ${have === null ? "absent" : have || "unlabelled"} -> ${sources}; building`);
  try {
    dockerAt(args);
  } catch (err) {
    throw new CezarLaunchError(`proxy image build failed: ${err.message}\nbuild it with\ndocker ${args.join(" ")}`);
  }
  const now = label();
  if (now !== sources) {
    throw new CezarLaunchError(`proxy image build left ${image} with sources label ${JSON.stringify(now ?? "")}, not ${sources}; build it with\ndocker ${args.join(" ")}`);
  }
  log(`proxy image ${image}: sources ${now}`);
  return image;
}
