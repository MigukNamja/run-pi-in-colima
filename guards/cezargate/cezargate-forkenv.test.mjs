import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv, gateFixture } from "../gatefixture.mjs";

function fixture(body, listed = "zanity\\n") {
  return gateFixture({
    prefix: "cezargate-forkenv-",
    dirs: ["vito/cezar/lib", ".github/scripts", "tmp"],
    files: {
      "package.json": JSON.stringify({ scripts: { gate: "x" } }),
      "tmp/fork.sha": "abc\n",
      "tmp/step-baseline.txt": "",
      ".github/scripts/verify-local.sh": `if [ "$1" = --list ]; then printf '${listed}'; exit 0; fi\n${body}`,
    },
  });
}

function gate(root, mode, env = {}) {
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", mode], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "gate-scratch"), CEZAR_GATE_TMP_RESOLVED: "", ...env } });
}

const stepOut = (line, step = "zanity") => `printf '\\n== ${step}\\n   ${line}\\n\\n== summary\\n   0 passed, 1 failed, 0 skipped\\n   failed: ${step}\\n'; exit 1\n`;
const baseline = (root, steps) => writeFileSync(join(root, "tmp/step-baseline.txt"), steps ? `${steps}\n` : "");
const marker = (root) => readFileSync(join(root, "tmp/environment-failure"), "utf8");

const PIN = "zanity version is 1.2.3 but vito/cezar/lib/tools.list pins 9.9.9; a different zanity can turn the whole backlog new";
const MISSING = "FAIL zanity — the step cannot run here: install zanity";
const INFRA = 'gate-verdict: {"status":"failure","failureClass":"infra","reason":"store unreachable"}';
const CODE = "new finding: unused-variable at src/x.mjs";

for (const [name, line] of [["a tool that is not the pin", PIN], ["a tool the machine lacks", MISSING], ["an infra verdict", INFRA]]) {
  test(`the fork-point baseline ends the run as an environment failure for ${name}`, () => {
    const root = fixture(stepOut(line));
    const r = gate(root, "scoped-baseline");
    assert.equal(r.status, 75, r.stdout + r.stderr);
    assert.match(r.stderr, /ENVIRONMENT FAILURE: step zanity fails for an environment reason/);
    assert.match(marker(root), /^step=zanity\nreason=.+/);
    assert.equal(readFileSync(join(root, "tmp/step-baseline.txt"), "utf8"), "", "an environment fault is never recorded as forgivable");
    assert.match(readFileSync(join(root, "tmp/gate-failure.scoped-baseline.txt"), "utf8"), /kind=error/);
  });
}

test("the fork-point baseline still forgives a code failure whose output carries an env-shaped line at a deeper indent", () => {
  const body = `printf '\\n== zanity\\n   ${CODE}\\n      gate-verdict: {"status":"failure","failureClass":"infra","reason":"a nested fixture printed it"}\\n\\n== summary\\n   0 passed, 1 failed, 0 skipped\\n   failed: zanity\\n'; exit 1\n`;
  const root = fixture(body);
  const r = gate(root, "scoped-baseline");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(root, "tmp/step-baseline.txt"), "utf8"), "zanity\n");
});

test("the fork-point baseline still forgives a step that already fails for a code reason", () => {
  const root = fixture(stepOut(CODE));
  const r = gate(root, "scoped-baseline");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /steps already failing at the fork point: zanity/);
  assert.equal(readFileSync(join(root, "tmp/step-baseline.txt"), "utf8"), "zanity\n");
});

for (const [name, line] of [["a tool that is not the pin", PIN], ["a tool the machine lacks", MISSING]]) {
  test(`scoped does not forgive a baseline step that fails for ${name}`, () => {
    const root = fixture(stepOut(line));
    baseline(root, "zanity");
    const r = gate(root, "scoped");
    assert.equal(r.status, 75, r.stdout + r.stderr);
    assert.match(r.stderr, /ENVIRONMENT FAILURE/);
    assert.match(marker(root), /step=zanity/);
    assert.doesNotMatch(r.stdout, /not counted/);
  });
}

test("cheap does not forgive a baseline step that fails for an environment reason", () => {
  const root = fixture(stepOut(INFRA, "ccn"));
  baseline(root, "ccn");
  const r = gate(root, "cheap");
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(r.stderr, /ENVIRONMENT FAILURE/);
  assert.match(marker(root), /step=ccn/);
});

test("scoped still forgives a baseline step whose fork-point failure was a code fault", () => {
  const root = fixture(stepOut(CODE));
  baseline(root, "zanity");
  const r = gate(root, "scoped");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /step zanity was already failing at the fork point; not counted/);
});

const CODE_FAIL = `printf '\\n== stepa\\n   ${CODE}\\n\\n== summary\\n   0 passed, 1 failed, 0 skipped\\n   failed: stepa\\n'; exit 1\n`;
const TWO_STEPS = `case "$2" in
  stepa) ${CODE_FAIL.trimEnd()};;
  stepb) { [ -d "$TMPDIR" ] && echo survived || echo gone; } > tmp/scratch-alive; exit 0;;
esac
exit 0
`;

const DIE = "cezar-gate: ENVIRONMENT FAILURE: scratch directory /nope cannot execute files (noexec); not a code failure, do not repair";
const NO_SECTION = `printf '${DIE}\\n'; exit 75\n`;
const DIE_IN_SECTION = `printf '\\n== stepa\\n   ${DIE}\\n\\n== summary\\n   0 passed, 1 failed, 0 skipped\\n   failed: stepa\\n'; exit 1\n`;

function scratchFixture(body) {
  return { root: fixture(body, "stepa\\nstepb\\n"), home: mkdtempSync(join(tmpdir(), "cezargate-scratch-home-")) };
}

function scratchGate({ root, home }) {
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "scoped-baseline"], {
    cwd: root,
    encoding: "utf8",
    env: { ...cleanEnv(), HOME: home, XDG_CACHE_HOME: join(home, "cache"), CEZAR_GATE_TMP_RESOLVED: "", CEZAR_GATE_MIN_KB: "1" },
  });
}

for (const [name, body] of [["a step that died without emitting its own section", NO_SECTION], ["a step whose section carries the gate's own environment failure", DIE_IN_SECTION]]) {
  test(`the fork-point baseline never forgives ${name}`, () => {
    const fixtureRun = scratchFixture(`case "$2" in stepa) ${body.trimEnd()};; esac\nexit 0\n`);
    const r = scratchGate(fixtureRun);
    assert.equal(r.status, 75, r.stdout + r.stderr);
    assert.match(r.stderr, /ENVIRONMENT FAILURE: step stepa/);
    assert.equal(readFileSync(join(fixtureRun.root, "tmp/step-baseline.txt"), "utf8"), "", "a failure the step's own output does not attribute to the code is never recorded as forgivable");
    assert.match(marker(fixtureRun.root), /^step=stepa\nreason=.+/);
    assert.match(readFileSync(join(fixtureRun.root, "tmp/gate-failure.scoped-baseline.txt"), "utf8"), /kind=error/);
  });
}

test("a step's subshell leaves the shared scratch directory standing for the next step", () => {
  const fixtureRun = scratchFixture(TWO_STEPS);
  const r = scratchGate(fixtureRun);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(fixtureRun.root, "tmp/scratch-alive"), "utf8"), "survived\n", "the first step's subshell deleted the scratch directory every later step needs");
});

test("the fork-point baseline records only the step that failed for a code reason", () => {
  const fixtureRun = scratchFixture(TWO_STEPS);
  const r = scratchGate(fixtureRun);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(fixtureRun.root, "tmp/step-baseline.txt"), "utf8"), "stepa\n");
});

test("a refused environment cause reads as an environment failure to errored, so no repair session starts", () => {
  const root = fixture(stepOut(PIN));
  gate(root, "scoped-baseline");
  const r = spawnSync("bash", ["vito/cezar/cezar-gate.sh", "errored"], { cwd: root, encoding: "utf8", env: cleanEnv() });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /environment failure/);
});

function wholeFixture() {
  const root = fixture("");
  mkdirSync(join(root, "bin"));
  return root;
}

function wholetree(root, line) {
  writeFileSync(join(root, "bin/npm"), `#!/usr/bin/env bash\n${stepOut(line)}`, { mode: 0o755 });
  return gate(root, "wholetree", { PATH: `${join(root, "bin")}:${process.env.PATH}` });
}

test("wholetree ends the run as an environment failure instead of reporting the step as a finding", () => {
  const root = wholeFixture();
  const r = wholetree(root, PIN);
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(r.stderr, /ENVIRONMENT FAILURE: step zanity/);
  assert.match(marker(root), /step=zanity/);
});

test("wholetree ends the run when a step already baselined for a code reason fails for an environment reason", () => {
  const root = wholeFixture();
  baseline(root, "zanity");
  const r = wholetree(root, INFRA);
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(r.stderr, /ENVIRONMENT FAILURE: step zanity/);
  assert.match(marker(root), /step=zanity/);
});

test("wholetree still reports a step that failed for a code reason as a finding", () => {
  const root = wholeFixture();
  const r = wholetree(root, CODE);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FAILED: wholetree/);
  assert.ok(!existsSync(join(root, "tmp/environment-failure")));
});