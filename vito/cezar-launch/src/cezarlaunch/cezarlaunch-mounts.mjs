import assert from "node:assert/strict";
import { join, resolve, sep } from "node:path";
import * as nodeFs from "node:fs";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { CezarLaunchError, DATA_TARGET, REPOS_TARGET, SCRATCH_TARGET, SKILLS_TARGET } from "./cezarlaunch-shared.mjs";

const OTHER_ROOTS = [".colima", "Library/Keychains", ".cezar/secrets"];
const CEZAR_FOLDERS = ["cockpit", "repos", "scratch"];

const within = (a, b) => {
  assert(typeof a === "string", `within asks whether ${JSON.stringify(a)} sits under ${JSON.stringify(b)}, and refuseOverlap passes it the resolved and the real forms of one candidate path`);
  assert(typeof b === "string", `within compares against ${JSON.stringify(b)}, and every root it checks is a resolved directory the cockpit must not overlap`);
  return a === b || a.startsWith(b + sep);
};
const hostDir = (p) => {
  assert(typeof p === "string", `hostDir looks for a directory at ${JSON.stringify(p)}, and its callers pass the resolved source of a mount`);
  const st = existsSync(p) ? statSync(p) : null;
  assert(st === null || typeof st.isDirectory === "function", `hostDir found ${JSON.stringify(p)} on the host as ${typeof st}, and the directory test is the only reason a mount is offered for it`);
  return st === null ? false : st.isDirectory();
};
const safeReal = (p, real) => {
  assert(typeof p === "string", `safeReal resolves ${JSON.stringify(p)} before the overlap check, and the path it cannot resolve is the one it falls back on`);
  assert(typeof real === "function", `safeReal asks ${typeof real} for the real path, and the caller hands it realpathSync or its own stand-in`);
  try { return real(resolve(p)); } catch { return resolve(p); }
};

export const cockpitDir = (home) => {
  assert(typeof home === "string", `cockpitDir builds the data volume source of ${JSON.stringify(home)}, and the launcher hands it the home the cockpit writes under`);
  const dir = resolve(join(home, ".cezar", "cockpit"));
  assert(dir.startsWith(resolve(home)), `cockpitDir answered ${dir}, and the data volume is mounted at all only because it stays inside the home it was derived from`);
  return dir;
};
export const reposDir = (home) => {
  assert(typeof home === "string", `reposDir builds the clone directory of ${JSON.stringify(home)}, and launch shares the clones the agent leaves there`);
  const dir = resolve(join(home, ".cezar", "repos"));
  assert(dir.endsWith(join(".cezar", "repos")), `reposDir answered ${dir}, and the clones are shared only from the one directory this launcher owns`);
  return dir;
};
export const scratchDir = (home) => {
  assert(typeof home === "string", `scratchDir builds the handoff directory of ${JSON.stringify(home)}, and launch shares the handoffs the agent leaves there`);
  const dir = resolve(join(home, ".cezar", "scratch"));
  assert(dir === resolve(dir), `scratchDir answered ${dir} for the home ${JSON.stringify(home)}, and the overlap check compares plain paths, so a directory still carrying .. or a doubled slash would slip past it`);
  return dir;
};
export const scratchPresent = ({ home = homedir() } = {}) => {
  assert(typeof home === "string", `scratchPresent looks for the handoffs of ${JSON.stringify(home)}, and launch asks it before it offers the scratch mount at all`);
  const dir = scratchDir(home);
  assert(dir.startsWith(resolve(home)), `scratchPresent probed ${dir}, and the scratch mount is only offered for a directory under the home it was asked about`);
  return hostDir(dir);
};

function refuseOverlap({ label, source, home, forbidden = [], skip, real = realpathSync }) {
  assert(typeof home === "string", `refuseOverlap checks the ${label} at ${JSON.stringify(source)} against the home ${JSON.stringify(home)}, and every root it builds is under that home`);
  assert(Array.isArray(forbidden), `refuseOverlap refuses the ${label} that touches ${JSON.stringify(forbidden)}, and the caller lists the mount sources the cockpit must not overlap`);
  const roots = [...OTHER_ROOTS.map((p) => join(home, p)), ...CEZAR_FOLDERS.filter((n) => n !== skip).map((n) => join(home, ".cezar", n)), ...forbidden]
    .flatMap((p) => [resolve(p), safeReal(p, real)]);
  assert(roots.every((r) => typeof r === "string" && r.startsWith("/")), `refuseOverlap checked the ${label} against ${JSON.stringify(roots)}, and a root that is not an absolute path would match nothing and let the overlap through`);
  const forms = [resolve(source), safeReal(source, real)];
  const hit = roots.find((r) => forms.some((s) => within(s, r) || within(r, s)));
  if (hit) throw new CezarLaunchError(`${label} ${source} overlaps ${hit}`);
}

export function dataMounts({ home = homedir(), forbidden = [] } = {}) {
  assert(Array.isArray(forbidden), `dataMounts refuses the data volume that touches ${JSON.stringify(forbidden)}, and the caller lists the sources the cockpit's own volume must not overlap`);
  const source = cockpitDir(home);
  refuseOverlap({ label: "data volume", source, home, forbidden, skip: "cockpit" });
  const mounts = [`${source}:${DATA_TARGET}:rw`];
  assert(mounts.every((m) => m.endsWith(`:${DATA_TARGET}:rw`)), `dataMounts answered ${JSON.stringify(mounts)}, and the cockpit's data volume is the only mount the launcher owns and it is always read-write`);
  return mounts;
}

export function reposMounts({ home = homedir(), forbidden = [], fs = nodeFs } = {}) {
  assert(Array.isArray(forbidden), `reposMounts refuses the clone directory that touches ${JSON.stringify(forbidden)}, and the caller lists the sources the clone directory must not overlap`);
  const source = reposDir(home);
  refuseOverlap({ label: "repos dir", source, home, forbidden, skip: "repos" });
  assert(typeof fs.mkdirSync === "function", `reposMounts creates ${source} with ${typeof fs.mkdirSync}, and docker binds a directory that does not exist as an empty file`);
  fs.mkdirSync(source, { recursive: true, mode: 0o755 });
  const mounts = [`${source}:${REPOS_TARGET}:rw`];
  assert(mounts.every((m) => m.startsWith(`${source}:`)), `reposMounts answered ${JSON.stringify(mounts)}, and the bind has to name the very directory it just created`);
  return mounts;
}

export function scratchMounts({ home = homedir(), forbidden = [], real = realpathSync } = {}) {
  assert(Array.isArray(forbidden), `scratchMounts refuses the handoff directory that touches ${JSON.stringify(forbidden)}, and the caller lists the sources the handoff directory must not overlap`);
  if (!scratchPresent({ home })) return [];
  const source = scratchDir(home);
  refuseOverlap({ label: "scratch dir", source, home, forbidden, skip: "scratch", real });
  const mounts = [`${source}:${SCRATCH_TARGET}:rw`];
  assert(mounts.every((m) => m.endsWith(`:${SCRATCH_TARGET}:rw`)), `scratchMounts answered ${JSON.stringify(mounts)}, and the handoffs the agent leaves behind are written into that directory`);
  return mounts;
}

export function skillsMounts({ home = homedir(), forbidden = [], isDir = hostDir, real = realpathSync } = {}) {
  assert(typeof isDir === "function", `skillsMounts asks ${typeof isDir} whether the declared skills directory is there, and the host's own filesystem answers that by default`);
  const declared = resolve(join(home, ".agents", "skills"));
  if (!isDir(declared)) return [];
  const source = real(declared);
  assert(typeof source === "string", `skillsMounts is about to bind ${JSON.stringify(source)}, and the bind has to name the real directory the declared one resolves to`);
  refuseOverlap({ label: "skills dir", source, home, forbidden, real });
  const mounts = [`${source}:${SKILLS_TARGET}:ro`];
  assert(mounts.every((m) => m.endsWith(`:${SKILLS_TARGET}:ro`)), `skillsMounts answered ${JSON.stringify(mounts)}, and the agent's skills are mounted read-only so the container cannot edit them`);
  return mounts;
}
