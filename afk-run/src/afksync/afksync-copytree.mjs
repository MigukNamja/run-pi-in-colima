import assert from "node:assert";
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

export function copyTree(src, dest) {
  assert(typeof src === "string" && src !== "", `copyTree copies from a path: src=${String(src)}`);
  assert(typeof dest === "string" && dest !== "", `copyTree writes to a path: dest=${String(dest)}`);
  const pending = [[src, dest]];
  while (pending.length > 0) {
    const [from, to] = pending.pop();
    const st = lstatSync(from);
    if (st.isSymbolicLink()) {
      rmSync(to, { force: true });
      symlinkSync(readlinkSync(from), to);
      continue;
    }
    if (st.isDirectory()) {
      mkdirSync(to, { recursive: true });
      for (const name of readdirSync(from).reverse()) pending.push([join(from, name), join(to, name)]);
      continue;
    }
    rmSync(to, { force: true });
    copyFileSync(from, to);
  }
}
