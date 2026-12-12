import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpTree } from "../harness/lib/cptree.mjs";

export const GATE = "vito/cezar/cezar-gate.sh";
export const REPAIR = "vito/cezar/cezar-repair.sh";

export { cleanEnv } from "./cezarenv.mjs";

const LIB_DIR = "vito/cezar/lib";

const GATE_LIBS = ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"];

export function gateFixture(opts = {}) {
  const { prefix = "cezargate-", dirs = [], scripts = [GATE], libs = GATE_LIBS, files = {} } = opts;
  const root = mkdtempSync(join(tmpdir(), prefix));
  for (const d of dirs) mkdirSync(join(root, d), { recursive: true });
  for (const s of scripts) cpTree(s, join(root, s));
  for (const l of libs) cpTree(`${LIB_DIR}/${l}`, join(root, LIB_DIR, l));
  for (const [name, file] of Object.entries(files)) writeFileSync(join(root, name), typeof file === "function" ? file(root) : file);
  return root;
}
