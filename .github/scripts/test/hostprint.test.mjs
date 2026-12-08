import { test } from "node:test";
import assert from "node:assert/strict";
import { fsTypeOf, gitEnvNames, hostPrint, timeoutDiagnosis, timedOutTests } from "../domainslib/hostprint.mjs";

const MOUNTS = [
  "20 1 0:1 / / rw - overlay overlay rw",
  "30 20 0:2 / /work rw - virtiofs work rw",
  "31 30 0:3 / /work/repo/tmp rw - ext4 /dev/sda rw",
].join("\n");

test("#1578 the filesystem of a path is the longest mount point that covers it", () => {
  assert.equal(fsTypeOf("/work/repo/x", MOUNTS), "virtiofs");
  assert.equal(fsTypeOf("/work/repo/tmp/a", MOUNTS), "ext4");
  assert.equal(fsTypeOf("/workshop", MOUNTS), "overlay");
  assert.equal(fsTypeOf("/x", ""), "unknown");
});

test("#1578 the git environment a hook leaks is named, never valued", () => {
  assert.equal(gitEnvNames({ GIT_DIR: "/secret", GIT_PREFIX: "", PATH: "x" }), "GIT_DIR GIT_PREFIX");
  assert.equal(gitEnvNames({ PATH: "x" }), "none");
});

test("#1578 the host print opens with host, git-env and fs lines", () => {
  const lines = hostPrint("/work/repo", { GIT_DIR: "/d", TMPDIR: "/work/repo/tmp" }, MOUNTS);
  assert.match(lines[0], /^# host: cpus=\d+ load1=[\d.]+ load5=[\d.]+$/);
  assert.equal(lines[1], "# git-env: GIT_DIR");
  assert.equal(lines[2], "# fs: root=virtiofs tmp=ext4");
});

const LOG = [
  "# host: cpus=16 load1=9.50 load5=8.00",
  "not ok 3 - guards/gitenvguard.test.mjs",
  "  ---",
  "  failureType: 'testTimeoutFailure'",
  "ok 4 - fine",
  "not ok 5 - plain failure",
  "  failureType: 'testCodeFailure'",
].join("\n");

test("#1578 timed-out tests are told apart from code failures", () => {
  assert.deepEqual(timedOutTests(LOG), ["guards/gitenvguard.test.mjs"]);
});

test("#1578 the diagnosis names the test and the load at start and at failure", () => {
  const why = timeoutDiagnosis(LOG, 11.5);
  assert.match(why, /1 test\(s\) hit the per-test deadline \(guards\/gitenvguard\.test\.mjs\)/);
  assert.match(why, /load1 at start 9\.50 on 16 cpus, at failure 11\.50/);
  assert.equal(timeoutDiagnosis("ok 1 - a\n", 1), null);
});
