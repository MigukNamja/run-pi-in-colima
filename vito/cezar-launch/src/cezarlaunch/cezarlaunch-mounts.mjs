import { join, resolve, sep } from "node:path";
import * as nodeFs from "node:fs";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { CezarLaunchError, DATA_TARGET, REPOS_TARGET, SCRATCH_TARGET, SKILLS_TARGET } from "./cezarlaunch-shared.mjs";

const OTHER_ROOTS = [".colima", "Library/Keychains", ".cezar/secrets"];
const CEZAR_FOLDERS = ["cockpit", "repos", "scratch"];

const within = (a, b) => a === b || a.startsWith(b + sep);
const hostDir = (p) => existsSync(p) && statSync(p).isDirectory();
const safeReal = (p, real) => { try { return real(resolve(p)); } catch { return resolve(p); } };

export const cockpitDir = (home) => resolve(join(home, ".cezar", "cockpit"));
export const reposDir = (home) => resolve(join(home, ".cezar", "repos"));
export const scratchDir = (home) => resolve(join(home, ".cezar", "scratch"));
export const scratchPresent = ({ home = homedir() } = {}) => hostDir(scratchDir(home));

function refuseOverlap({ label, source, home, forbidden = [], skip, real = realpathSync }) {
  const roots = [...OTHER_ROOTS.map((p) => join(home, p)), ...CEZAR_FOLDERS.filter((n) => n !== skip).map((n) => join(home, ".cezar", n)), ...forbidden]
    .flatMap((p) => [resolve(p), safeReal(p, real)]);
  const forms = [resolve(source), safeReal(source, real)];
  const hit = roots.find((r) => forms.some((s) => within(s, r) || within(r, s)));
  if (hit) throw new CezarLaunchError(`${label} ${source} overlaps ${hit}`);
}

export function dataMounts({ home = homedir(), forbidden = [] } = {}) {
  const source = cockpitDir(home);
  refuseOverlap({ label: "data volume", source, home, forbidden, skip: "cockpit" });
  return [`${source}:${DATA_TARGET}:rw`];
}

export function reposMounts({ home = homedir(), forbidden = [], fs = nodeFs } = {}) {
  const source = reposDir(home);
  refuseOverlap({ label: "repos dir", source, home, forbidden, skip: "repos" });
  fs.mkdirSync(source, { recursive: true, mode: 0o755 });
  return [`${source}:${REPOS_TARGET}:rw`];
}

export function scratchMounts({ home = homedir(), forbidden = [], real = realpathSync } = {}) {
  if (!scratchPresent({ home })) return [];
  const source = scratchDir(home);
  refuseOverlap({ label: "scratch dir", source, home, forbidden, skip: "scratch", real });
  return [`${source}:${SCRATCH_TARGET}:rw`];
}

export function skillsMounts({ home = homedir(), forbidden = [], isDir = hostDir, real = realpathSync } = {}) {
  const declared = resolve(join(home, ".agents", "skills"));
  if (!isDir(declared)) return [];
  const source = real(declared);
  refuseOverlap({ label: "skills dir", source, home, forbidden, real });
  return [`${source}:${SKILLS_TARGET}:ro`];
}
