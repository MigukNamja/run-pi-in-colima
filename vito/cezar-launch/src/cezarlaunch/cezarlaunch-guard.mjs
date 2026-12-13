import assert from "node:assert/strict";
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
  assert(typeof home === "string", `lockDir puts the start lock of ${JSON.stringify(home)} in the user's cache, and the launcher hands it the home two starts race over`);
  const dir = join(home, ".cache", "run-pi-in-colima", LOCK_NAME);
  assert(dir.endsWith(LOCK_NAME), `lockDir answered ${dir}, and every start looks for the one named lock rather than a lock per process`);
  return dir;
}

export function acquireStartLock({ home, fs = nodeFs, pid = process.pid, alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } }, log = () => {}, now = Date.now() }) {
  assert(typeof alive === "function", `acquireStartLock asks ${typeof alive} whether the lock's holder still runs, and the default probe signals the pid the lock names`);
  assert(typeof log === "function", `acquireStartLock reports ${typeof log} when it takes over a stale lock, and the launcher hands it the writer that puts the note on stderr`);
  const dir = lockDir({ home });
  fs.mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  const take = () => {
    assert(typeof pid === "number", `take writes the pid ${JSON.stringify(pid)} into the lock in ${dir}, and the next start signals that number to find out whether this one still runs`);
    fs.mkdirSync(dir);
    fs.writeFileSync(join(dir, "pid"), `${pid}\n`);
    return () => {
      assert(typeof dir === "string", `release removes the lock in ${JSON.stringify(dir)}, and the next start finds it gone the moment this start is finished`);
      fs.rmSync(dir, { recursive: true, force: true });
    };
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
  assert(typeof dir === "string", `holderPid reads the pid out of the lock in ${JSON.stringify(dir)}, and acquireStartLock asks about the directory it could not take`);
  let holder = 0;
  try { holder = Number(fs.readFileSync(join(dir, "pid"), "utf8").trim()); } catch { return 0; }
  assert(Number.isInteger(holder) && holder >= 0, `holderPid read ${JSON.stringify(holder)} out of the pid file in ${dir}, and the liveness check below signals that number`);
  return holder;
}

function refuseStrangerLock({ dir, fs, holder, pid, alive, now }) {
  assert(typeof alive === "function", `refuseStrangerLock asks ${typeof alive} about the lock's holder, and acquireStartLock hands it the probe that signals the pid`);
  assert(typeof pid === "number", `refuseStrangerLock compares the holder against the pid ${JSON.stringify(pid)}, and a holder equal to our own pid is this process, not a stranger`);
  if (holder && holder !== pid && alive(holder)) throw new CezarLaunchError(`another vito start is running (pid ${holder}); stop it, or remove ${dir} once you have checked`);
  const ageMs = ageOfLock({ dir, fs, now });
  if (!holder && ageMs < LOCK_GRACE_MS) throw new CezarLaunchError(`the start lock ${dir} has no holder pid and is only ${Math.round(ageMs / 100) / 10}s old: another vito start is taking it, retry`);
}

function ageOfLock({ dir, fs, now }) {
  assert(typeof dir === "string", `ageOfLock measures the lock in ${JSON.stringify(dir)}, and refuseStrangerLock asks how old the lock it could not take is`);
  const stat = fs.statSync(dir, { throwIfNoEntry: false });
  assert(stat === undefined || typeof stat.mtimeMs === "number", `ageOfLock saw the lock directory as ${JSON.stringify(stat)}, and the grace check subtracts its mtime from the clock`);
  return stat ? now - stat.mtimeMs : Infinity;
}

export function sweepWorkDirs({ home, repo, fs = nodeFs, log = () => {} }) {
  assert(typeof log === "function", `sweepWorkDirs reports ${typeof log} what it removed, and the launcher hands it the writer that puts the note on stderr`);
  const root = cloneDir({ home, repo });
  if (!fs.existsSync(root)) return [];
  const swept = fs.readdirSync(root).filter((name) => STALE_DIRS.some((prefix) => name.startsWith(prefix)));
  assert(swept.every((name) => STALE_DIRS.some((prefix) => name.startsWith(prefix))), `sweepWorkDirs swept ${JSON.stringify(swept)} out of ${root}, and only the staging directories the prefix table lists are safe to remove`);
  for (const name of swept) fs.rmSync(join(root, name), { recursive: true, force: true });
  if (swept.length) log(`swept ${swept.length} stale work dir(s) under ${root}`);
  return swept;
}

export function requireCleanFork({ tree, git }) {
  assert(typeof git === "function", `requireCleanFork asks ${typeof git} for the fork tree's status, and the launcher hands it the git wrapper it built`);
  assert(typeof tree === "string", `requireCleanFork checks ${JSON.stringify(tree)}, and the launcher hands it the fork tree the cockpit image is built from`);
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
  assert(typeof docker === "function", `imageLabel inspects ${JSON.stringify(tag)} through ${typeof docker}, and every caller hands it the runner that talks to the daemon`);
  assert(typeof label === "string", `imageLabel reads the label ${JSON.stringify(label)} off ${JSON.stringify(tag)}, and the callers compare it against the pinned sha and the sources digest`);
  let out = "";
  try {
    out = docker(["image", "inspect", "--format", `{{index .Config.Labels "${label}"}}`, tag]).trim();
  } catch {
    return "";
  }
  assert(typeof out === "string", `imageLabel read ${typeof out} out of the inspect of ${tag}, and a label that is not text would read as no label at all`);
  return out;
}

function describeStale({ have, haveSources, sha, sources }) {
  assert(typeof sha === "string", `describeStale explains the image labelled ${JSON.stringify(have)} against the pinned ${JSON.stringify(sha)}, and ensureImage logs that line before it builds`);
  const line = have !== sha ? `sha ${have || "absent"} -> ${sha}` : `sources ${haveSources || "unlabelled"} -> ${sources}`;
  assert(line.startsWith("sha ") || line.startsWith("sources "), `describeStale answered ${JSON.stringify(line)}, and the log line has to name the label that changed`);
  return line;
}

export function ensureImage({ docker, sha, tree, build, sources = sourcesDigest(), log = () => {} }) {
  assert(typeof docker === "function", `ensureImage inspects ${JSON.stringify(sha)} through ${typeof docker}, and the launcher hands it the runner that talks to the daemon`);
  assert(typeof build === "function", `ensureImage builds the cockpit image through ${typeof build}, and the launcher hands it the build step the image module owns`);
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
  assert(typeof docker === "function", `ensureProxyImage inspects ${JSON.stringify(image)} through ${typeof docker}, and the launcher hands it the runner that talks to the daemon`);
  assert(typeof dockerAt === "function", `ensureProxyImage builds the proxy image through ${typeof dockerAt}, and the caller overrides it only when docker runs somewhere else`);
  const label = () => {
    assert(typeof image === "string", `label reads the ${PROXY_SOURCES_LABEL} label of ${JSON.stringify(image)}, and ensureProxyImage compares it against the digest it is about to build`);
    let text = null;
    try {
      text = docker(["image", "inspect", "--format", `{{index .Config.Labels "${PROXY_SOURCES_LABEL}"}}`, image]).trim();
    } catch {
      return null;
    }
    assert(typeof text === "string", `label read ${typeof text} out of the inspect of ${image}, and only null means the image carries no sources label at all`);
    return text;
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
