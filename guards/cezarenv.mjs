import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let slotDir;
let idleDir;

function idleLoad() {
  if (idleDir && existsSync(join(idleDir, "psi"))) return idleDir;
  idleDir = mkdtempSync(join(tmpdir(), "cezarenv-idle-"));
  writeFileSync(join(idleDir, "psi"), "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n");
  writeFileSync(join(idleDir, "loadavg"), "0.00 0.00 0.00 1/1 1\n");
  return idleDir;
}

export function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("CEZAR_") && !k.startsWith("CEZ_")) env[k] = v;
  slotDir ??= mkdtempSync(join(tmpdir(), "cezarenv-slots-"));
  const idle = idleLoad();
  return { ...env, CEZAR_SLOT_DIR: slotDir, CEZAR_PSI_FILE: join(idle, "psi"), CEZAR_LOADAVG_FILE: join(idle, "loadavg"), ...extra };
}
