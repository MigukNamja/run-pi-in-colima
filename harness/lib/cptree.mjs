import { copyFileSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

export function cpTree(src, dest, opts = {}) {
  const st = lstatSync(src);
  mkdirSync(dirname(dest), { recursive: true });
  const keep = opts.filter ?? (() => true);
  if (!keep(src, dest)) return;
  if (st.isSymbolicLink()) {
    rmSync(dest, { force: true });
    symlinkSync(readlinkSync(src), dest);
  } else if (st.isDirectory()) {
    mkdirSync(dest, { recursive: true });
    for (const name of readdirSync(src)) cpTree(join(src, name), join(dest, name), opts);
  } else {
    rmSync(dest, { force: true });
    copyFileSync(src, dest);
  }
}
