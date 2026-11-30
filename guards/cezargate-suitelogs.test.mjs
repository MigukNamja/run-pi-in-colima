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

const WHOLE = (tap, summary) => `if [ "$1" = --list ]; then echo suite; exit 0; fi
${tap ? `printf '%s\\n' ${tap} > "$VERIFY_LOG.host-0.log"` : ":"}
${summary ? `echo '11 domain suites passed, 0 failed, 0 could not run'` : "echo nothing"}
[ -z "$FAIL" ] || { echo '   failed: suite'; exit 1; }
`;

function whole(cmd, verify, extra = {}, keep) {
  const root = keep ?? mkdtempSync(join(tmpdir(), "cezargate-whole-"));
  mkdirSync(join(root, "vito/cezar"), { recursive: true });
  mkdirSync(join(root, ".github/scripts"), { recursive: true });
  mkdirSync(join(root, "tmp"), { recursive: true });
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { gate: "x", verify: "bash .github/scripts/verify-local.sh" } }));
  writeFileSync(join(root, "tmp/step-baseline.txt"), "");
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), verify);
  const env = { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "scratch"), CEZAR_GATE_TMP_RESOLVED: "", ...extra };
  const r = spawnSync("bash", ["vito/cezar/cezar-gate.sh", cmd], { cwd: root, encoding: "utf8", env });
  return { root, r };
}

test("suite-baseline passes on green TAP in the logs with a summary-only stdout", () => {
  const { root, r } = whole("suite-baseline", WHOLE("'ok 1 - a'", true));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(root, "tmp/suite-baseline.txt"), "utf8"), "");
});

test("suite-baseline passes on the domain summary alone", () => {
  const { r } = whole("suite-baseline", WHOLE("", true));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("suite-baseline dies with exit 2 on neither TAP nor summary", () => {
  const { r } = whole("suite-baseline", WHOLE("", false));
  assert.equal(r.status, 2, r.stdout + r.stderr);
});

test("baseline titles come from the logs and wholetree reports only new ones", () => {
  const old = "'not ok 1 - old breaks'";
  const { root, r } = whole("suite-baseline", WHOLE(old, true), { FAIL: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, "tmp/suite-baseline.txt"), "utf8"), /old breaks/);
  const same = whole("wholetree", WHOLE(old, false), { FAIL: "1" }, root);
  assert.equal(same.r.status, 0, same.r.stdout + same.r.stderr);
  const more = whole("wholetree", WHOLE(`${old} 'not ok 2 - fresh breaks'`, false), { FAIL: "1" }, root);
  assert.notEqual(more.r.status, 0);
  assert.match(more.r.stdout, /fresh breaks/);
  assert.doesNotMatch(more.r.stdout, /old breaks;/);
});
