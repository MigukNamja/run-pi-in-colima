import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";

export class MountRefusal extends Error {}

export function realPathOrParent(p) {
  const abs = resolve(p);
  if (existsSync(abs)) return realpathSync(abs);
  const parent = dirname(abs);
  return parent === abs ? abs : resolve(realPathOrParent(parent), basename(abs));
}

function within(inner, outer) {
  return inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
}

export function assertMountsSafe(mounts, forbidden) {
  const guarded = forbidden.filter(Boolean).map(realPathOrParent);
  for (const m of mounts) {
    const src = realPathOrParent(m.hostPath);
    const hit = guarded.find((g) => within(g, src) || within(src, g));
    if (hit) throw new MountRefusal(`mount ${m.hostPath} covers or sits inside the host-only path ${hit}; a step container never sees it`);
  }
}
