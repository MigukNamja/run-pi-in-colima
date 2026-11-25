import { join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { CezarLaunchError, DATA_TARGET } from "./cezarlaunch-shared.mjs";

const OTHER_ROOTS = [".colima", "Library/Keychains"];

const within = (a, b) => a === b || a.startsWith(b + sep);

export function dataMounts({ home = homedir(), forbidden = [] } = {}) {
  const source = resolve(join(home, ".cezar"));
  const roots = [...OTHER_ROOTS.map((p) => join(home, p)), ...forbidden].map((p) => resolve(p));
  const hit = roots.find((r) => within(source, r) || within(r, source));
  if (hit) throw new CezarLaunchError(`data volume ${source} overlaps ${hit}`);
  return [`${source}:${DATA_TARGET}:rw`];
}
