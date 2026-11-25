import { resolve, join, sep } from "node:path";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { VitoProxyError } from "./vitoproxy-shared.mjs";
import { CA_DIR } from "./vitoproxy-lifecycle.mjs";

export const WORKSPACE_TARGET = "/home/agent/workspace";

export const homeForbidden = (home = homedir()) =>
  [".cezar", ".colima", "Library/Keychains", `.${["sandcastle", "secrets"].join("-")}`].map((p) => join(home, p));

const within = (a, b) => a === b || a.startsWith(b + sep);

export function sandboxMounts({ workspace, sandboxCaDir, forbidden = [], home = homedir(), exists = existsSync }) {
  const roots = [...homeForbidden(home), ...forbidden].map((p) => resolve(p));
  const checkout = join(resolve(workspace), ".scratch", "cezar");
  if (exists(checkout)) roots.push(checkout);
  const mounts = [
    { source: workspace, target: WORKSPACE_TARGET, mode: "rw" },
    { source: sandboxCaDir, target: CA_DIR, mode: "ro" },
  ];
  for (const { source } of mounts) {
    const src = resolve(source);
    const hit = roots.find((r) => within(src, r) || within(r, src));
    if (hit) throw new VitoProxyError(`sandbox mount ${src} exposes ${hit}`);
  }
  return mounts.map((m) => `${resolve(m.source)}:${m.target}:${m.mode}`);
}
