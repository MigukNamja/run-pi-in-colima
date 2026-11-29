import { copyFileSync, cpSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

function walk(src, dest, keep) {
  const st = lstatSync(src);
  if (!keep(src, dest)) return;
  if (st.isSymbolicLink()) {
    rmSync(dest, { force: true });
    symlinkSync(readlinkSync(src), dest);
  } else if (st.isDirectory()) {
    mkdirSync(dest, { recursive: true });
    for (const name of readdirSync(src)) walk(join(src, name), join(dest, name), keep);
  } else {
    rmSync(dest, { force: true });
    copyFileSync(src, dest);
  }
}

export function cpTree(src, dest, opts = {}) {
  mkdirSync(dirname(dest), { recursive: true });
  if (process.platform === "darwin") cpSync(src, dest, { recursive: true, ...opts });
  else walk(src, dest, opts.filter ?? (() => true));
}
