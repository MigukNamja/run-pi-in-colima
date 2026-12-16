import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const LIB = join(import.meta.dirname, "..", "..", "vito", "cezar", "lib", "gate-slots.sh");
const TRIED_ENV = "SUITE_SLOT_TRIED";
const WRAP = `. "$1"
shift
slot_acquire
exec "$@"`;

export function slotHeld(env = process.env) {
  const held = env.CEZAR_SLOT_HELD ?? "";
  assert(typeof held === "string", `slotHeld reads CEZAR_SLOT_HELD off ${typeof env}; the runner passes process.env and a caller that hands over anything else reads no slot, then re-execs itself inside one it already holds`);
  assert(held === "" || held.split(":").length === 3, `CEZAR_SLOT_HELD is ${JSON.stringify(held)}, which gate-slots.sh writes as <dir>:<index>:<pid>; a held value of any other shape admits the run on a slot nobody holds`);
  return held !== "";
}

export function slotReexec({ argv, env = process.env, root = process.cwd(), label = "suite", write = (line) => process.stderr.write(`${line}\n`) } = {}) {
  assert(Array.isArray(argv) && argv.length > 0, `the re-exec runs ${JSON.stringify(argv)}; a runner re-execs itself with its own command line, and an empty argv would exit 0 having run nothing`);
  assert(typeof root === "string" && root !== "", `the wrapper sources ${LIB} from ${JSON.stringify(root)}; an empty root sources the library relative to wherever the runner happened to start, and admits the run from a slot directory nobody chose`);
  assert(typeof label === "string" && label !== "", `the queued line is signed ${JSON.stringify(label)} so the operator can tie it to the runner that printed it, and an empty label leaves a wait with no owner`);
  assert(typeof write === "function", `slotReexec reports with ${typeof write}; the slot line and any refusal are the only trace a queued run leaves, and a writer that is not a function throws where a wait should be announced`);
  if (slotHeld(env) || env[TRIED_ENV] === "1") return null;
  if (!existsSync(LIB)) {
    write(`${label}: ${LIB} is not readable from ${root}; running without admission`);
    return null;
  }
  write(`${label}: re-executing under a slot; ${TRIED_ENV}=1 keeps the re-exec from looping`);
  const child = spawnSync("bash", ["-c", WRAP, "slot", LIB, ...argv], { cwd: root, env: { ...env, [TRIED_ENV]: "1" }, stdio: "inherit" });
  if (child.error) {
    write(`${label}: the slot wrapper could not be spawned (${child.error.message}); running without a slot`);
    return null;
  }
  const code = child.status ?? 1;
  assert(child.status === null || Number.isInteger(child.status), `the slotted run ended on ${JSON.stringify(child.status)} with signal ${JSON.stringify(child.signal)}; a run with neither reported nothing, and its code is what the caller returns`);
  return code;
}