import { copyFileSync, cpSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import assert from "node:assert";

export function cpTree(src, dest, opts = {}) {
  assert(typeof src === "string", `cpTree copies from a path: src=${String(src)}`);
  assert(typeof dest === "string", `cpTree writes to a path: dest=${String(dest)}`);
  const keep = opts.filter ?? (() => true);
  assert(typeof keep === "function", `cpTree filters entries with a function: filter=${String(opts.filter)}`);
  mkdirSync(dirname(dest), { recursive: true });
  if (process.platform === "darwin") {
    cpSync(src, dest, { recursive: true, ...opts, verbatimSymlinks: true });
    return;
  }
  const pending = [[src, dest]];
  while (pending.length > 0) {
    const [cur, curDest] = pending.pop();
    const st = lstatSync(cur);
    if (!keep(cur, curDest)) continue;
    if (st.isSymbolicLink()) {
      rmSync(curDest, { force: true });
      symlinkSync(readlinkSync(cur), curDest);
    } else if (st.isDirectory()) {
      mkdirSync(curDest, { recursive: true });
      for (const name of readdirSync(cur).reverse()) pending.push([join(cur, name), join(curDest, name)]);
    } else {
      rmSync(curDest, { force: true });
      copyFileSync(cur, curDest);
    }
  }
}
