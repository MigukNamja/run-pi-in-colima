import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
  assert(scripts.every((s) => statSync(join(root, s)).size > 0), `gateFixture copied ${scripts.length} gate scripts into ${root} and at least one landed empty — the suite runs the copied script, and a zero-byte gate exits 0 without doing anything, so the fixture reports a passing gate for a run that never happened`);
  assert(
    Object.entries(files)
      .filter(([, file]) => typeof file !== "function")
      .every(([name, file]) => readFileSync(join(root, name), "utf8") === file),
    `gateFixture wrote the fixture files a caller handed it as text into ${root} and one of them does not read back as what was passed — the script under test then runs against content the caller never wrote`,
  );
  return root;
}
