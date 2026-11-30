import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "./cezarenv.mjs";
import { cpTree } from "../harness/lib/cptree.mjs";

const VERIFY = `if [ "$1" = --list ]; then echo suite; exit 0; fi
printf '%s\\n' 'not ok 1 - alpha breaks' 'not ok 2 - beta breaks' > "$VERIFY_LOG.host-0.log"
echo "   suite log: $VERIFY_LOG"
exit 1
`;

function run() {
  const root = mkdtempSync(join(tmpdir(), "cezargate-logs-"));
  mkdirSync(join(root, "vito/cezar"), { recursive: true });
  mkdirSync(join(root, ".github/scripts"), { recursive: true });
  mkdirSync(join(root, "tmp"));
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { gate: "x" } }));
  writeFileSync(join(root, "tmp/fork.sha"), "abc\n");
  writeFileSync(join(root, "tmp/step-baseline.txt"), "");
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), VERIFY);
  const env = { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "scratch"), CEZAR_GATE_TMP_RESOLVED: "" };
  const r = spawnSync("bash", ["vito/cezar/cezar-gate.sh", "scoped"], { cwd: root, encoding: "utf8", env });
  return { root, r };
}

test("a failed suite step keeps its logs in the worktree and prints the failing titles", () => {
  const { root, r } = run();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const kept = join(root, "tmp/gate-logs/verify-suite.log.host-0.log");
  assert.ok(existsSync(kept), r.stdout);
  assert.match(readFileSync(kept, "utf8"), /not ok 1 - alpha breaks/);
  assert.match(r.stdout, /suite logs kept at tmp\/gate-logs\//);
  assert.match(r.stdout, /alpha breaks/);
  assert.match(r.stdout, /beta breaks/);
});
