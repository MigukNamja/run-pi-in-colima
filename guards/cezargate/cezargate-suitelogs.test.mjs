import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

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
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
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

test("baseline titles come from the logs", () => {
  const old = "'not ok 1 - old breaks'";
  const { root, r } = whole("suite-baseline", WHOLE(old, true), { FAIL: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, "tmp/suite-baseline.txt"), "utf8"), /old breaks/);
});

const STEPS = `if [ "$1" = --list ]; then printf '%s\\n' deps suite health; exit 0; fi
echo "$*" > "$PWD/tmp/verify-args"
[ -z "$FAIL" ] || { echo '   failed: health'; exit 1; }
`;

test("wholetree names every verify step but suite, so the suite runs once under coverage", () => {
  const { root, r } = whole("wholetree", STEPS);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const args = readFileSync(join(root, "tmp/verify-args"), "utf8");
  assert.match(args, /--all --strict --only deps --only health/);
  assert.doesNotMatch(args, /suite/);
});

test("wholetree still fails on a non-suite step that was green at the fork point", () => {
  const { r } = whole("wholetree", STEPS, { FAIL: "1" });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /steps failed: health/);
});

test("suite-baseline records an early failure followed by output past the pipe buffer", () => {
  const tap = "'not ok 1 - early'; yes 'ok 2 - filler line for the pipe buffer' | head -n 4000";
  const verify = WHOLE(tap, false).replace("printf '%s\\n' 'not ok 1 - early'; yes", "{ printf '%s\\n' 'not ok 1 - early'; yes").replace("head -n 4000", "head -n 4000; }");
  const { root, r } = whole("suite-baseline", verify);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, "tmp/suite-baseline.txt"), "utf8"), /early/);
});
