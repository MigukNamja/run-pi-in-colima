import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";
import { withRepo, push } from "../../.github/scripts/test/pushgate-fixtures.mjs";

const VAR = "PREPUSH_SUITE_JUDGED_TREE";
const SHIP = join(import.meta.dirname, "../../vito/cezar/lib/ship.sh");
const GIT = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];

function treeOf(repo) {
  return repo.g("rev-parse", "HEAD^{tree}").trim();
}

test("a push whose judged tree is the pushed tree skips the suite, says so and still runs the other steps", () => {
  withRepo((repo) => {
    repo.commit("a clean change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const tree = treeOf(repo);
    const r = push(repo, "", { [VAR]: tree });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, new RegExp(`pre-push: suite skipped — covcapture judged tree ${tree}`));
    assert.match(r.out, /gating origin\/main\.\.HEAD \(1 commit\(s\)\) — comments secrets assertions docscope zanityledger agentsbudget ccn filelength zanity depgraph complexity soft/);
    assert.match(r.out, /PASS comments/);
    assert.match(r.out, /PASS complexity/);
    assert.doesNotMatch(r.out, /PASS suite/);
    assert.equal(r.suiteCalls, "");
  });
});

test("a blocked push that skipped the suite names the steps that ran in its re-run hint", () => {
  withRepo((repo) => {
    repo.commit("a clean change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo, "", { [VAR]: treeOf(repo), FAKE_GITLEAKS_RC: "1" });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /npm run verify -- --strict --only comments .* --only complexity --only soft\n/);
    assert.doesNotMatch(r.out, /--only suite/);
  });
});

test("a push with a different judged tree, an empty one or none runs the suite", () => {
  withRepo((repo) => {
    repo.commit("a clean change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    for (const env of [{ [VAR]: "0".repeat(40) }, { [VAR]: "" }, {}]) {
      const r = push(repo, "", env);
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /PASS suite/);
      assert.doesNotMatch(r.out, /suite skipped/);
      assert.match(r.suiteCalls, /app/);
    }
  });
});

function shipRepo() {
  const root = mkdtempSync(join(tmpdir(), "suiteskip-ship-"));
  const git = (cwd, ...a) => spawnSync("git", [...GIT, ...a], { cwd, encoding: "utf8" });
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  git(root, "init", "--bare", "-b", "main", origin);
  git(root, "clone", origin, work);
  writeFileSync(join(work, "a"), "1");
  git(work, "add", "a");
  git(work, "commit", "-m", "init");
  mkdirSync(join(work, "tmp"));
  writeFileSync(join(work, ".git/hooks/pre-push"), `#!/bin/sh\nprintf '%s' "\${${VAR}-UNSET}" > "${root}/seen"\n`, { mode: 0o755 });
  return { root, work, git };
}

function publishSeen(verdict) {
  const { root, work, git } = shipRepo();
  const tree = git(work, "rev-parse", "HEAD^{tree}").stdout.trim();
  if (verdict) writeFileSync(join(work, "tmp/covcapture.tree"), verdict === "tree" ? tree : verdict);
  const env = { ...cleanEnv(), CEZ_BASE: "main", CEZ_GITHUB_NUMBER: "7", PATH: process.env.PATH };
  spawnSync("bash", ["-c", `source <(sed '/^case /,$d' "${SHIP}"); push_branch work/x`], { cwd: work, encoding: "utf8", env });
  return { seen: readFileSync(join(root, "seen"), "utf8"), tree };
}

test("ship hands the push the judged tree only when the verdict names the pushed tree", () => {
  const ok = publishSeen("tree");
  assert.equal(ok.seen, ok.tree);
  assert.equal(publishSeen("f".repeat(40)).seen, "");
  assert.equal(publishSeen(null).seen, "");
});

function captureRoot(suiteGuard) {
  const root = mkdtempSync(join(tmpdir(), "suiteskip-cap-"));
  for (const d of ["vito/cezar/lib", ".github/scripts", "tmp", "afk-run/src/afksync", "harness/lib"]) mkdirSync(join(root, d), { recursive: true });
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "afk-run/src/afksync/afksync-suitecfg.mjs"), 'export const COVERAGE_CAPTURE_GLOBS = ["x.test.mjs"];\n');
  writeFileSync(join(root, ".github/scripts/suite-guard.mjs"), suiteGuard);
  writeFileSync(join(root, ".github/scripts/suite-log-verdict.sh"), "exit 0\n");
  writeFileSync(join(root, "harness/lib/v8tolcov.mjs"), 'import { writeFileSync } from "node:fs";\nwriteFileSync("coverage/js-lcov.info", "TN:\\n");\n');
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", [...GIT, "add", "-A"], { cwd: root });
  spawnSync("git", [...GIT, "commit", "-qm", "c"], { cwd: root });
  return root;
}

function capture(root) {
  const env = { ...cleanEnv(), CEZAR_GATE_TMP_RESOLVED: "", CEZAR_GATE_TMP: mkdtempSync(join(tmpdir(), "suiteskip-scratch-")) };
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "coverage-capture"], { cwd: root, encoding: "utf8", env });
}

const GREEN = 'process.stdout.write("ok 1 - a\\n1..1\\n# tests 1\\n# pass 1\\n# fail 0\\n# skipped 0\\n");\n';

test("a passing capture records the tree it judged and a later failed capture deletes that verdict", () => {
  const root = captureRoot(GREEN);
  const r = capture(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const tree = spawnSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root, encoding: "utf8" }).stdout.trim();
  assert.equal(readFileSync(join(root, "tmp/covcapture.tree"), "utf8").trim(), tree);
  writeFileSync(join(root, ".github/scripts/suite-guard.mjs"), "process.exit(1);\n");
  assert.notEqual(capture(root).status, 0);
  assert.equal(existsSync(join(root, "tmp/covcapture.tree")), false);
});
