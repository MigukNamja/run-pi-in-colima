import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const VERDICT = join(ROOT, ".github", "scripts", "suite-log-verdict.sh");

const SUITE_TAP = (biteLine, skipped) => `TAP version 13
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
  "ok 371 - \\#119: the fixture-file allowlist tolerates only the dummy token literals # SKIP gitleaks not installed — the local hooks run this check where gitleaks is installed";
const AFKDOCTOR_STANZA =
  "ok 372 - the opt-in E2E stanza skips with a named reason and exit 0 # SKIP skip: launchctl unavailable — the E2E stanza needs a real scheduler host with a running docker (colima)";

function runWithSkips(skipLines) {
  return `TAP version 13
ok 370 - context-file check migrates onto the word-bounded token matcher (#62)
${PASSED}
${skipLines.join("\n")}
# tests ${394 + skipLines.length}
# suites 0
# pass 394
# fail 0
# cancelled 0
# skipped ${skipLines.length}
# todo 0
`;
}

function verdict(log, args = []) {
  const dir = mkdtempSync(join(tmpdir(), "suitelog-"));
  try {
    const path = join(dir, "suite.log");
    if (log !== null) writeFileSync(path, log);
    const r = spawnSync("bash", [VERDICT, ...args, path], { encoding: "utf8" });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the verdict accepts a run in which the bite test passed", () => {
  const r = verdict(SUITE_TAP(PASSED, false));
  assert.equal(r.status, 0, `expected a pass, got ${r.status}: ${r.stderr}`);
});

test("the verdict accepts the unescaped spelling CI emitted for the same test", () => {
  const r = verdict(SUITE_TAP(PASSED.replace("\\#119", "#119"), false));
  assert.equal(r.status, 0, `expected a pass, got ${r.status}: ${r.stderr}`);
});

test("the verdict refuses a run whose bite test skipped, and says why", () => {
  const r = verdict(SUITE_TAP(SKIPPED, true));
  assert.notEqual(r.status, 0, "a skipped bite test must not pass this job");
  assert.match(r.stderr, /skipped/i, "the reason must name the skip");
  assert.match(r.stderr, /gitleaks not installed/, "and quote the skip's own line");
});

test("the verdict tolerates exactly one by-design skip: the #355 afkdoctor opt-in stanza", () => {
  const r = verdict(runWithSkips([AFKDOCTOR_STANZA]));
  assert.equal(r.status, 0, `the stanza's named-reason skip is by design (scheduler-only E2E); got ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /only by-design skips ran/, "the verdict must say what it tolerated");
});

test("the verdict refuses any other skip alongside the tolerated stanza, and names the foreign one", () => {
  const foreign = "ok 373 - some other guard # SKIP docker unavailable";
  const r = verdict(runWithSkips([AFKDOCTOR_STANZA, foreign]));
  assert.notEqual(r.status, 0, "a foreign skip must not ride in behind the tolerated one");
  assert.match(r.stderr, /some other guard/, "the foreign skip's own line must surface");
  assert.ok(!r.stderr.includes("opt-in E2E stanza"), "the tolerated stanza must not be reported as a refusal");
});

test("#560 the verdict refuses a run with a failed test, quoting the failing line and the fail count", () => {
  const log = `TAP version 13
${PASSED}
not ok 380 - host: the fixture's assertion failed
# tests 394
# suites 0
# pass 393
# fail 1
# cancelled 0
# skipped 0
# todo 0
`;
  const r = verdict(log);
  assert.notEqual(r.status, 0, "a red suite must never be reported as green");
  assert.match(r.stderr, /a test failed/);
  assert.match(r.stderr, /not ok 380 - host: the fixture's assertion failed/);
  assert.match(r.stderr, /# fail 1/);
});

test("#560 a nonzero # fail count refuses even when no not-ok line survives the log", () => {
  const log = `TAP version 13
${PASSED}
# tests 394
# suites 0
# pass 393
# fail 2
# cancelled 0
# skipped 0
# todo 0
`;
  const r = verdict(log);
  assert.notEqual(r.status, 0, "the summary alone must be enough to refuse");
  assert.match(r.stderr, /# fail 2/);
});

test("the verdict is fail-closed about a summary that counts skips the log never details", () => {
  const log = `TAP version 13
${PASSED}
# tests 394
# suites 0
# pass 393
# fail 0
# cancelled 0
# skipped 1
# todo 0
`;
  const r = verdict(log);
  assert.notEqual(r.status, 0, "a counted-but-undetailed skip must not pass");
  assert.match(r.stderr, /no skip line was found/, "the mismatch must be named");
});

test("the verdict refuses a run that never reached the bite test", () => {
  const r = verdict(SUITE_TAP("# (the bite test is absent from this log)", false));
  assert.notEqual(r.status, 0, "an absent bite test must not pass this job");
  assert.match(r.stderr, /#119/, "the reason must name the test");
});

test("the verdict is fail-closed: a log it cannot read as TAP is a failure", () => {
  const missing = verdict(null);
  assert.notEqual(missing.status, 0, "a missing file must not pass this job");
  const empty = verdict("");
  assert.notEqual(empty.status, 0, "an empty file must not pass this job");
  const untap = verdict("ok 1 - something\n");
  assert.notEqual(untap.status, 0, "output with no TAP summary must not pass this job");
});

test("#619 the verdict refuses a zero-test summary in both variants — node prints 1..0 and exits 0 when a glob matches nothing, so an empty mount reported PASS", () => {
  const log = `TAP version 13
1..0
# tests 0
# suites 0
# pass 0
# fail 0
# cancelled 0
# skipped 0
# todo 0
`;
  const bite = verdict(log);
  assert.notEqual(bite.status, 0, "an empty suite must not pass the bite variant");
  assert.match(bite.stderr, /the suite ran no tests/, "the finding must be named");
  const nobite = verdict(log, ["--no-bite"]);
  assert.notEqual(nobite.status, 0, "an empty suite must not pass the --no-bite variant — #593's empty mount reported PASS there");
  assert.match(nobite.stderr, /the suite ran no tests/, "the finding must be named there too");
  assert.match(nobite.stderr, /# tests 0/, "the refusal must quote the summary line it refuses");
});

test("#619 a --no-bite suite with tests still passes — the floor refuses only the zero-test summary", () => {
  const log = `TAP version 13
ok 1 - a domain test
# tests 1
# suites 0
# pass 1
# fail 0
# cancelled 0
# skipped 0
# todo 0
`;
  const r = verdict(log, ["--no-bite"]);
  assert.equal(r.status, 0, `a one-test --no-bite suite must pass, got ${r.status}: ${r.stderr}`);
});
