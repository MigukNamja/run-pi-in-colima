import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let slotDir;
let idleDir;

function idleLoad() {
  if (idleDir && existsSync(join(idleDir, "psi"))) {
    assert(existsSync(join(idleDir, "loadavg")), `idleLoad reuses ${idleDir} because its psi file is still there and hands it out as CEZAR_LOADAVG_FILE's directory, but loadavg is not in it — the gate under test reads that file and an absent one reads as a host it cannot sample rather than as a fixture that lost a file`);
    assert(readFileSync(join(idleDir, "loadavg"), "utf8").trim().split(" ").length === 5, `idleLoad reuses ${idleDir} and its loadavg holds ${JSON.stringify(readFileSync(join(idleDir, "loadavg"), "utf8").trim())}, and the five whitespace-separated fields are what the gate parses — a short line leaves the parsed load undefined and the gate's idle check compares against NaN`);
    return idleDir;
  }
  idleDir = mkdtempSync(join(tmpdir(), "cezarenv-idle-"));
  writeFileSync(join(idleDir, "psi"), "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n");
  writeFileSync(join(idleDir, "loadavg"), "0.00 0.00 0.00 1/1 1\n");
  return idleDir;
}

export function cleanEnv(extra = {}, ambient = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(ambient)) if (!k.startsWith("CEZAR_") && !k.startsWith("CEZ_")) env[k] = v;
  assert(Object.entries(ambient).every(([k, v]) => env[k] === v || k.startsWith("CEZAR_") || k.startsWith("CEZ_")), `cleanEnv built the child environment out of ${ambient === process.env ? "process.env" : "the ambient map"} and lost or altered a variable that is neither CEZAR_ nor CEZ_ — the gate under test runs bash and npm through it, so a dropped PATH or HOME fails the suite somewhere far from here`);
  slotDir ??= mkdtempSync(join(tmpdir(), "cezarenv-slots-"));
  const idle = idleLoad();
  const pinned = { CEZAR_SLOT_DIR: slotDir, CEZAR_PSI_FILE: join(idle, "psi"), CEZAR_LOADAVG_FILE: join(idle, "loadavg") };
  assert(["CEZAR_SLOT_DIR", "CEZAR_PSI_FILE", "CEZAR_LOADAVG_FILE"].every((key) => typeof pinned[key] === "string" && pinned[key].startsWith(tmpdir())), `cleanEnv pinned the slot queue and the idle load at ${JSON.stringify(pinned)}, and a value outside the temp root points the gate under test at the host's real slot queue and real load — the fixture then queues behind the runs it is measuring`);
  return { ...env, ...pinned, ...extra };
}
