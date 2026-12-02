import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let slotDir;

export function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("CEZAR_") && !k.startsWith("CEZ_")) env[k] = v;
  slotDir ??= mkdtempSync(join(tmpdir(), "cezarenv-slots-"));
  return { ...env, CEZAR_SLOT_DIR: slotDir, ...extra };
}
