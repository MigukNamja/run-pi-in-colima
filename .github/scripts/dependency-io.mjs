import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function run(opts, bin, args, root, env = process.env) {
  assert(typeof bin === "string" && bin !== "", `run was asked to spawn ${JSON.stringify(bin)}; an empty or non-string program name makes spawnSync report a failure that reads as the command refusing`);
  assert(Array.isArray(args), `run's argv for ${bin} is ${typeof args}, and spawnSync would run the program name alone instead of the arguments`);
  assert(typeof root === "string" && root !== "", `run would spawn ${bin} in cwd ${JSON.stringify(root)}; an empty cwd silently inherits this process's directory and runs the command somewhere else`);
  assert(opts && typeof opts === "object", `run's options are ${typeof opts}, and the caller reads its timeouts and env off that object`);
  const r = spawnSync(bin, args, { cwd: root, encoding: "utf8", env });
  if (r.status !== 0) return { ok: false, why: (r.stderr || r.stdout || "no output").trim().split("\n").slice(0, 2).join(" ") };
  return { ok: true, out: r.stdout };
}

export function json(read) {
  assert(typeof read === "object" && read !== null, `json reads ${JSON.stringify(read)} instead of the { ok, out } result run() returns`);
  if (!read.ok) return read;
  let payload;
  try {
    payload = JSON.parse(read.out);
  } catch {
    return { ok: false, why: "the payload is not JSON" };
  }
  assert(payload !== undefined, `the ${read.out.length}-character output parsed to ${typeof payload}; a caller reading fields off it would fail far from here`);
  return { ok: true, payload };
}
