import { join, resolve, sep } from "node:path";
import * as nodeFs from "node:fs";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { CezarLaunchError, DATA_TARGET, REPOS_TARGET, SKILLS_TARGET } from "./cezarlaunch-shared.mjs";

const OTHER_ROOTS = [".colima", "Library/Keychains", ".cezar/secrets"];

const within = (a, b) => a === b || a.startsWith(b + sep);

export const cockpitDir = (home) => resolve(join(home, ".cezar", "cockpit"));

export function dataMounts({ home = homedir(), forbidden = [] } = {}) {
  const source = cockpitDir(home);
  const roots = [...OTHER_ROOTS.map((p) => join(home, p)), ...forbidden].map((p) => resolve(p));
  const hit = roots.find((r) => within(source, r) || within(r, source));
  if (hit) throw new CezarLaunchError(`data volume ${source} overlaps ${hit}`);
  return [`${source}:${DATA_TARGET}:rw`];
}

export const reposDir = (home) => resolve(join(home, ".cezar", "repos"));

export function reposMounts({ home = homedir(), forbidden = [], fs = nodeFs } = {}) {
  const source = reposDir(home);
  const roots = [...OTHER_ROOTS.map((p) => join(home, p)), cockpitDir(home), ...forbidden].map((p) => resolve(p));
  const hit = roots.find((r) => within(source, r) || within(r, source));
  if (hit) throw new CezarLaunchError(`repos dir ${source} overlaps ${hit}`);
  fs.mkdirSync(source, { recursive: true, mode: 0o755 });
  return [`${source}:${REPOS_TARGET}:rw`];
}

const safeReal = (p, real) => { try { return real(resolve(p)); } catch { return resolve(p); } };

export function skillsMounts({ home = homedir(), forbidden = [], isDir = (p) => existsSync(p) && statSync(p).isDirectory(), real = (p) => realpathSync(p) } = {}) {
  const declared = resolve(join(home, ".agents", "skills"));
  if (!isDir(declared)) return [];
  const source = real(declared);
  const roots = [...OTHER_ROOTS.map((p) => join(home, p)), cockpitDir(home), ...forbidden].flatMap((p) => [resolve(p), safeReal(p, real)]);
  const hit = roots.find((r) => within(source, r) || within(r, source));
  if (hit) throw new CezarLaunchError(`skills dir ${source} overlaps ${hit}`);
  return [`${source}:${SKILLS_TARGET}:ro`];
}
