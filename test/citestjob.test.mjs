// Seam: the `npm test (ubuntu)` job actually RUNS #119's gitleaks bite test
// (#139), and the gitleaks pin it needs cannot drift away from the one the
// local gate documents.
//
// The bite test in test/secretgate.test.mjs skips itself when no gitleaks
// binary is found. That skip is green, so for as long as this job ran without
// gitleaks, one test never executed and the fixture allowlist in
// .gitleaks.toml had no automation behind it: widen it back to path-only and
// every job stays green. #119 fixed the allowlist; #139 is the guard that the
// fix is still exercised.
//
// Two ways this can silently stop being true, so two kinds of check:
//   1. the run reports a skip and passes anyway — .github/scripts/
//      suite-log-verdict.sh must refuse that log. It is EXECUTED here against
//      synthetic TAP logs, not grepped: a source-only check would still pass
//      with the parsing broken.
//   2. the wiring is deleted (the install step, the verdict call) — the
//      workflow's own text must still say install → suite → verdict, and the
//      pin must live in exactly one place inside .github/.
//
// Misses: the runner's behaviour (network fetch of the pinned asset, the
// binary actually running) — that is what the job's log shows, and what AC 3
// in #139 asks CI to report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const VERDICT = join(ROOT, ".github", "scripts", "suite-log-verdict.sh");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const ACTION = join(ROOT, ".github", "actions", "install-gitleaks", "action.yml");
const TEST_YML = join(WORKFLOWS, "test.yml");
const SECRET_YML = join(WORKFLOWS, "secret-scan.yml");
const HOOK = join(ROOT, ".githooks", "pre-commit");

// One TAP run of the whole suite, as node 22 writes it when it is not on a
// TTY (CI), with the #119 bite test in the state under test. Note the escaped
// name: node writes a test name's leading "#" as "\#" in TAP. The ticket's CI
// log shows the same test unescaped, so both spellings must be accepted.
const RUN = (biteLine, skipped) => `TAP version 13
# Subtest: context-file check migrates onto the word-bounded token matcher (#62)
ok 370 - context-file check migrates onto the word-bounded token matcher (#62)
${biteLine}
# tests 394
# suites 0
# pass ${skipped ? 393 : 394}
# fail 0
# cancelled 0
# skipped ${skipped ? 1 : 0}
# todo 0
`;

const PASSED =
  "ok 371 - \\#119: the fixture-file allowlist tolerates only the dummy token literals";
const SKIPPED =
  "ok 371 - \\#119: the fixture-file allowlist tolerates only the dummy token literals # SKIP gitleaks not installed — the secret-scan CI workflow runs this check for real";

function verdict(log) {
  const dir = mkdtempSync(join(tmpdir(), "suitelog-"));
  try {
    const path = join(dir, "suite.log");
    if (log !== null) writeFileSync(path, log);
    const r = spawnSync("bash", [VERDICT, path], { encoding: "utf8" });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the verdict accepts a run in which the bite test passed", () => {
  const r = verdict(RUN(PASSED, false));
  assert.equal(r.status, 0, `expected a pass, got ${r.status}: ${r.stderr}`);
});

test("the verdict accepts the unescaped spelling CI emitted for the same test", () => {
  const r = verdict(RUN(PASSED.replace("\\#119", "#119"), false));
  assert.equal(r.status, 0, `expected a pass, got ${r.status}: ${r.stderr}`);
});

test("the verdict refuses a run whose bite test skipped, and says why", () => {
  const r = verdict(RUN(SKIPPED, true));
  assert.notEqual(r.status, 0, "a skipped bite test must not pass this job");
  assert.match(r.stderr, /skipped/i, "the reason must name the skip");
  assert.match(r.stderr, /gitleaks not installed/, "and quote the skip's own line");
});

test("the verdict refuses a run that never reached the bite test", () => {
  const r = verdict(RUN("# (the bite test is absent from this log)", false));
  assert.notEqual(r.status, 0, "an absent bite test must not pass this job");
  assert.match(r.stderr, /#119/, "the reason must name the test");
});

test("the verdict is fail-closed: a log it cannot read as TAP is a failure", () => {
  for (const [what, log] of [
    ["a missing file", null],
    ["an empty file", ""],
    ["output with no TAP summary", "ok 1 - something\n"],
  ]) {
    const r = verdict(log);
    assert.notEqual(r.status, 0, `${what} must not pass this job`);
  }
});

test("test.yml installs gitleaks before the suite and refuses a skip afterwards", () => {
  const yml = readFileSync(TEST_YML, "utf8");
  const install = yml.indexOf("./.github/actions/install-gitleaks");
  // Anchor on the command, not the job NAME (which also reads "npm test").
  const suite = yml.indexOf("npm test -- --test-reporter=tap");
  const verdictAt = yml.indexOf("suite-log-verdict.sh");
  assert.ok(install > -1, "the job must install the pinned gitleaks (#139)");
  assert.ok(suite > install, "the install must come BEFORE the suite runs");
  assert.ok(verdictAt > suite, "the job must read the suite log after the suite runs");
  assert.match(yml, /--test-reporter=tap/, "the log this verdict parses must be pinned to TAP, not left to the default reporter");
});

test("the gitleaks pin lives once under .github/, and exactly the gitleaks workflows install it", () => {
  const asset = /gitleaks_(\d+\.\d+\.\d+)_linux_x64\.tar\.gz/;
  const sha = /\b([0-9a-f]{64})\b/g;
  const action = readFileSync(ACTION, "utf8");
  assert.ok(asset.test(action) && sha.test(action), `the composite action must carry the version and sha256 (${ACTION})`);
  // (a) No workflow carries its own copy of the pin — asserted over ALL files
  // in the directory, so a new workflow cannot quietly inline the asset/sha.
  for (const wf of readdirSync(WORKFLOWS)) {
    const text = readFileSync(join(WORKFLOWS, wf), "utf8");
    assert.ok(!asset.test(text), `${wf} must not carry its own copy of the pin — use ./.github/actions/install-gitleaks`);
  }
  // (b) Exact set, not a loop over every workflow: test.yml and secret-scan.yml
  // are the two that install gitleaks — workflow-lint.yml (#143) deliberately
  // does not (no gitleaks there), so "every workflow installs it" was the
  // wrong model and went red the moment a third workflow existed.
  const GITLEAKS_USERS = ["secret-scan.yml", "test.yml"];
  const installing = readdirSync(WORKFLOWS)
    .filter((wf) => readFileSync(join(WORKFLOWS, wf), "utf8").includes("./.github/actions/install-gitleaks"))
    .sort();
  assert.deepEqual(
    installing,
    GITLEAKS_USERS,
    "exactly test.yml and secret-scan.yml must install gitleaks — a workflow silently dropping the install (or an unneeded one adding it) must fail here",
  );
});

test("the pin agrees with the install hint the local gate prints", () => {
  // The hook tells a developer how to install the pinned binary. If that hint
  // drifts from CI's pin, the local gate scans with a different ruleset than
  // the backstop — a split that no run would report.
  const action = readFileSync(ACTION, "utf8");
  const hook = readFileSync(HOOK, "utf8");
  const version = action.match(/gitleaks_(\d+\.\d+\.\d+)_linux_x64/)?.[1];
  const sha = action.match(/\b([0-9a-f]{64})\b/)?.[1];
  assert.ok(version && sha, "the action must pin both a version and a sha256");
  assert.match(hook, new RegExp(`v${version.replace(/\./g, "\\.")}`), `.githooks/pre-commit must name v${version}`);
  assert.match(hook, new RegExp(`gitleaks_${version.replace(/\./g, "\\.")}_linux_x64`), ".githooks/pre-commit must name the same asset");
  assert.ok(hook.includes(sha), ".githooks/pre-commit must carry the same sha256 as CI");
});

// #235: the sandbox containers are aarch64, so the hook carries a second
// pinned pair (arm64 asset + its sha256 from the release's checksums file).
// CI's action stays x64 (the runners are), so this pin has no second in-repo
// copy to agree with — the literals below mirror it purely to catch a
// corrupted or dropped arm64 pin, the same drift-detection the agreement
// test above gives the x64 pair.
const ARM64_ASSET = "gitleaks_8.30.1_linux_arm64.tar.gz";
const ARM64_SHA = "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080";

test("the hook carries a pinned arm64 pair next to the x64 one (#235)", () => {
  const hook = readFileSync(HOOK, "utf8");
  assert.match(hook, new RegExp(ARM64_ASSET.replace(/\./g, "\\.")), ".githooks/pre-commit must name the arm64 asset");
  assert.ok(hook.includes(ARM64_SHA), ".githooks/pre-commit must carry the arm64 sha256");
});

test("the printed install hint is arch-aware: the pinned pair follows uname -m (#235)", () => {
  // Execute the hook, not grep it: the case statement could carry both pins
  // and still print the wrong one. A stub uname earlier on PATH simulates
  // each host arch; a throwaway HOME keeps $HOME/.local/bin/gitleaks absent
  // so the missing-binary branch always runs.
  const runHook = (arch) => {
    const dir = mkdtempSync(join(tmpdir(), "archhint-"));
    try {
      const stubBin = join(dir, "bin");
      mkdirSync(stubBin);
      writeFileSync(join(stubBin, "uname"), `#!/bin/sh\necho ${arch}\n`, { mode: 0o755 });
      const home = join(dir, "home");
      mkdirSync(home);
      const path = `${stubBin}:/usr/bin:/bin`;
      const probe = spawnSync("sh", ["-c", "command -v gitleaks"], { env: { PATH: path, HOME: home } });
      // Not-found is 1 under bash, 127 under dash — any non-zero means absent.
      assert.notEqual(probe.status, 0, `test env broken: gitleaks resolves under the stub PATH (${path})`);
      const r = spawnSync("bash", [HOOK], {
        env: { PATH: path, HOME: home, PI_CODING_AGENT: "1" },
        encoding: "utf8",
      });
      return { status: r.status, stderr: r.stderr };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  for (const [arch, asset, sha] of [
    ["x86_64", "gitleaks_8.30.1_linux_x64.tar.gz", "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb"],
    ["aarch64", ARM64_ASSET, ARM64_SHA],
    ["arm64", ARM64_ASSET, ARM64_SHA],
  ]) {
    const r = runHook(arch);
    assert.equal(r.status, 1, `${arch}: a missing gitleaks must still block (fail-closed)`);
    assert.match(r.stderr, /gitleaks is not installed/, `${arch}: the block reason must survive`);
    assert.match(r.stderr, new RegExp(asset.replace(/\./g, "\\.")), `${arch}: must print the matching pinned asset`);
    assert.ok(r.stderr.includes(sha), `${arch}: must print the matching pinned sha256`);
  }

  // An arch with no pin: still blocked, still told not to bypass, never a
  // wrong-arch command.
  const unknown = runHook("riscv64");
  assert.equal(unknown.status, 1, "an unpinned arch must still block (fail-closed)");
  assert.match(unknown.stderr, /riscv64/, "the message must name the unpinned arch");
  assert.match(unknown.stderr, /Do not bypass this gate/, "the bypass warning must survive");
  assert.ok(!unknown.stderr.includes("linux_x64") && !unknown.stderr.includes("linux_arm64"),
    "an unpinned arch must not be handed a pinned asset it cannot run");
});
