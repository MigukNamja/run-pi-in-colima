import { spawnSync } from "node:child_process";

export function run(opts, bin, args, root, env = process.env) {
  const r = spawnSync(bin, args, { cwd: root, encoding: "utf8", env });
  if (r.status !== 0) return { ok: false, why: (r.stderr || r.stdout || "no output").trim().split("\n").slice(0, 2).join(" ") };
  return { ok: true, out: r.stdout };
}

export function json(read) {
  if (!read.ok) return read;
  try { return { ok: true, payload: JSON.parse(read.out) }; } catch { return { ok: false, why: "the payload is not JSON" }; }
}
