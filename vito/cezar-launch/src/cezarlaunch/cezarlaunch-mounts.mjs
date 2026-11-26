import { join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { CezarLaunchError, DATA_TARGET } from "./cezarlaunch-shared.mjs";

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
