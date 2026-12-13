import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { GATE, REPAIR, cleanEnv, gateFixture } from "../gatefixture.mjs";

const yaml = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");

function sh(root, cmd, env = {}) {
  return spawnSync("bash", ["-c", cmd], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "scratch"), CEZAR_GATE_TMP_RESOLVED: "", ...env } });
}

function repoint(root, from, to) {
  const gate = join(root, "vito/cezar/cezar-gate.sh");
  const src = readFileSync(gate, "utf8");
  assert.ok(src.includes(from), `${gate} no longer names ${from}, so the fixture is repointing at a string that is not there`);
  writeFileSync(gate, src.split(from).join(to));
}

function repo() {
  const root = gateFixture({
    prefix: "cezartrusted-",
    scripts: [GATE, REPAIR],
    dirs: ["afk-run/src/afksync"],
    files: {
      "afk-run/src/diffcov.mjs": "",
      "afk-run/src/afksync/old.mjs": "export const COVERAGE_CAPTURE_GLOBS = ['a'];\n",
    },
  });
  repoint(root, "afksync/afksync-suitecfg.mjs", "afksync/old.mjs");
  sh(root, "git init -q && git config user.email a@b && git config user.name n && git add -A && git commit -qm base && git rev-parse HEAD > tmp-fork && mkdir -p tmp && mv tmp-fork tmp/fork.sha");
  return root;
}

function stage(root) {
  const r = sh(root, 'rm -rf tmp/trusted && mkdir -p tmp/trusted && git archive "$(cat tmp/fork.sha)" afk-run/src vito/cezar | tar -x -C tmp/trusted');
  assert.equal(r.status, 0, r.stderr);
}

const trusted = (root, mode) => sh(root, `CEZAR_ROOT="$PWD" bash tmp/trusted/${GATE} ${mode}`);

test("a commit that adds a gate-imported module and repoints the gate at it is refused with the two-phase message", () => {
  const root = repo();
  stage(root);
  repoint(root, "afksync/old.mjs", "afksync/afksync-captureglobs.mjs");
  sh(root, "cp afk-run/src/afksync/old.mjs afk-run/src/afksync/afksync-captureglobs.mjs && git add -A && git commit -qm change");
  const r = trusted(root, "preflight");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /afksync\/afksync-captureglobs\.mjs.*two-phase/s);
});

test("preflight refuses a tree whose gate imports an afk-run/src module the tree lacks", () => {
  const root = repo();
  stage(root);
  repoint(root, "afksync/old.mjs", "afksync/afksync-captureglobs.mjs");
  sh(root, "git add -A && git commit -qm change");
  const r = trusted(root, "preflight");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /afksync\/afksync-captureglobs\.mjs/);
});

test("the trusted gate never resolves its modules against the tree under test", () => {
  const root = repo();
  stage(root);
  sh(root, "rm afk-run/src/afksync/old.mjs && git add -A && git commit -qm change");
  const r = trusted(root, "coverage-capture");
  assert.doesNotMatch(r.stderr, /absent from the fork-point tree/, r.stderr);
});

test("a gate error leaves an error record that the errored check reports", () => {
  const root = repo();
  sh(root, "rm afk-run/src/afksync/old.mjs");
  const r = sh(root, `bash ${GATE} coverage-capture`);
  assert.equal(r.status, 2, r.stderr);
  const rec = readFileSync(join(root, "tmp/gate-failure.coverage-capture.txt"), "utf8");
  assert.match(rec, /^kind=error$/m);
  assert.match(rec, /^reason=.*absent from the fork-point tree/m);
  const e = sh(root, `bash ${GATE} errored`);
  assert.equal(e.status, 0);
  assert.match(e.stdout, /gate error, not a finding/);
});

test("a finding record is not a gate error, so the errored check leaves it to the repair loop", () => {
  const root = repo();
  writeFileSync(join(root, "tmp/gate-failure.wholetree.txt"), "step=wholetree\nexit=1\nkind=finding\nreason=steps failed: shape\n");
  assert.equal(sh(root, `bash ${GATE} errored`).status, 1);
});

test("a successful gate run clears its own earlier failure record", () => {
  const root = repo();
  sh(root, "rm afk-run/src/afksync/old.mjs");
  sh(root, `bash ${GATE} coverage-capture`);
  assert.ok(existsSync(join(root, "tmp/gate-failure.coverage-capture.txt")));
  sh(root, "git checkout -q afk-run/src/afksync/old.mjs");
  sh(root, `bash ${GATE} coverage-capture`);
  assert.ok(existsSync(join(root, "tmp/gate-failure.coverage-capture.txt")) === false || !/absent/.test(readFileSync(join(root, "tmp/gate-failure.coverage-capture.txt"), "utf8")));
});

test("repair context omits the by-design tolerated steps and prints the gate's own failure record", () => {
  const root = repo();
  writeFileSync(join(root, "tmp/wholetree-out.txt"), "   FAIL suite — x\nnot ok 2 - real\n");
  writeFileSync(join(root, "tmp/gate-failure.coverage-capture.txt"), "step=coverage-capture\nexit=2\nkind=error\nreason=gate imports a missing module\n");
  const r = sh(root, `bash ${REPAIR} context`);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /FAIL suite/);
  assert.match(r.stdout, /not ok N - real/);
  assert.match(r.stdout, /reason=gate imports a missing module/);
});

test("the workflow runs the gate and repair scripts from the fork-point tree and routes gate errors away from repair", () => {
  assert.doesNotMatch(yaml, /bash vito\/cezar\/cezar-(gate|repair)\.sh/);
  assert.match(yaml, /git archive "\$b" afk-run\/src vito\/cezar/);
  assert.match(yaml, /from: covscore\.fail, to: infragate/);
  assert.match(yaml, /covcapture: \{\{nodes\.covcapture\.output\}\}/);
  assert.equal([...yaml.matchAll(/cezar-gate\.sh errored/g)].length, 2);
});
