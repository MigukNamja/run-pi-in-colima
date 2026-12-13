import assert from "node:assert/strict";
import { resolve, join, sep } from "node:path";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { VitoProxyError } from "./vitoproxy-shared.mjs";
import { CA_DIR } from "./vitoproxy-lifecycle.mjs";

export const WORKSPACE_TARGET = "/home/agent/workspace";

export const homeForbidden = (home = homedir()) => {
  assert(typeof home === "string", `homeForbidden hides ${typeof home}, and callers hand it the home directory the sandbox must never mount`);
  const paths = [".cezar", ".colima", "Library/Keychains", `.${["sandcastle", "secrets"].join("-")}`].map((p) => join(home, p));
  assert(new Set(paths).size === paths.length, `homeForbidden listed ${new Set(paths).size} of ${paths.length} distinct paths, and a duplicate would mount the same secret directory twice`);
  return paths;
};

const within = (a, b) => {
  assert(typeof a === "string", `within checks ${typeof a}, and sandboxMounts resolves each mount source before comparing`);
  assert(typeof b === "string", `within checks against ${typeof b}, and the roots it compares are resolved paths`);
  return a === b || a.startsWith(b + sep);
};

export function sandboxMounts({ workspace, sandboxCaDir, forbidden = [], home = homedir(), exists = existsSync }) {
  assert(typeof workspace === "string", `sandboxMounts mounts ${typeof workspace}, and callers hand it the workspace directory the sandbox works in`);
  assert(typeof sandboxCaDir === "string", `sandboxMounts mounts ${typeof sandboxCaDir}, and the run CA directory the sandbox reads must be a path`);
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
  const lines = mounts.map((m) => `${resolve(m.source)}:${m.target}:${m.mode}`);
  assert(lines.every((l) => l.endsWith(":rw") || l.endsWith(":ro")), `sandboxMounts built a mount without a mode, and a mount docker cannot read a mode from would fail at container start`);
  return lines;
}
