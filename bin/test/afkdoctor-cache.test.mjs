/**
 * The OK verdict cache: served byte-for-byte within the TTL and never
 * re-probed, DOWN and BLOCKED never cached, expiry and TTL 0 re-evaluating, a
 * malformed cache line re-evaluated — plus the last-log age humanizer over
 * the newest afk*.log mtime.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeAfkDoctorRepo, runDoctor, theLine } from "./afkdoctor-helpers.mjs";
import { seedCache, launchctlLists, plistFor, seedCrontab, CACHE, touchLog } from "./afkdoctor-state.mjs";

test("last log is the newest afk*.log mtime, humanized (<1m, m, h, d), and never when there are no logs", () => {
  const lastLogAge = (age, want) => {
    const dir = makeAfkDoctorRepo({});
    launchctlLists(dir, ["com.zeta.afk-queue"]);
    plistFor(dir, "com.zeta.afk-queue");
    touchLog(dir, "afk.log", age);
    const r = runDoctor(dir, ["check"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(theLine(r, `age-${want}`).endsWith(` | last log ${want}`), `expected last log ${want}, got: ${r.stdout}`);
    rmSync(dir, { recursive: true, force: true });
  };
  lastLogAge(45, "<1m");
  lastLogAge(300, "5m");
  lastLogAge(10830, "3h");
  lastLogAge(26 * 86400, "26d");
  const newestWins = makeAfkDoctorRepo({});
  launchctlLists(newestWins, ["com.zeta.afk-queue"]);
  plistFor(newestWins, "com.zeta.afk-queue");
  touchLog(newestWins, "afk.log", 26 * 86400);
  touchLog(newestWins, "afk-20260101T000000Z.log", 300);
  const r = runDoctor(newestWins, ["check"]);
  assert.ok(theLine(r, "newest").endsWith(" | last log 5m"), "the newest mtime wins regardless of filename");
  rmSync(newestWins, { recursive: true, force: true });
});

function servedScenario() {
  const dir = makeAfkDoctorRepo({});
  seedCache(dir, { line: "AFK queue OK — launchd:cached · preflight passes | last log 2m" });
  const r1 = runDoctor(dir, ["check"]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.stdout, "AFK queue OK — launchd:cached · preflight passes | last log 2m\n", "the cache is served byte-for-byte");
  return dir;
}

function freshOkCacheScenario() {
  const dir = makeAfkDoctorRepo({});
  const plog = join(dir, "probe-count.txt");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  plistFor(dir, "com.zeta.afk-queue");
  const first = runDoctor(dir, ["check"], { env: { PROBE_LOG: plog } });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(readFileSync(plog, "utf8").split("\n").filter((l) => l === "x").length, 1);
  seedCrontab(dir, []);
  rmSync(join(dir, "home", "Library", "LaunchAgents", "com.zeta.afk-queue.plist"));
  launchctlLists(dir, []);
  const second = runDoctor(dir, ["check"], { env: { PROBE_LOG: plog } });
  assert.equal(second.status, 0, "a fresh OK cache is served even though re-evaluation would find nothing");
  assert.equal(readFileSync(plog, "utf8").split("\n").filter((l) => l === "x").length, 1, "the served run never re-probes");
  return dir;
}

function expiredScenario() {
  const dir = makeAfkDoctorRepo({});
  const plog = join(dir, "probe-count.txt");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  plistFor(dir, "com.zeta.afk-queue");
  seedCache(dir, { age: 100000 });
  const r3 = runDoctor(dir, ["check"], { env: { PROBE_LOG: plog } });
  assert.equal(r3.status, 0, r3.stderr);
  assert.match(theLine(r3, "expired"), /unpinned/);
  assert.ok(existsSync(plog), "an expired cache re-evaluates (and re-probes)");
  return dir;
}

function zeroTtlScenario() {
  const dir = makeAfkDoctorRepo({});
  const plog = join(dir, "probe-count.txt");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  plistFor(dir, "com.zeta.afk-queue");
  seedCache(dir, { age: 0 });
  const r4 = runDoctor(dir, ["check"], { env: { PROBE_LOG: plog, AFK_DOCTOR_TTL_SECONDS: "0" } });
  assert.equal(r4.status, 0, r4.stderr);
  assert.ok(existsSync(plog), "TTL 0 forces re-evaluation every run");
  return dir;
}

function malformedScenario() {
  const dir = makeAfkDoctorRepo({});
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  plistFor(dir, "com.zeta.afk-queue");
  seedCache(dir, { line: "" });
  writeFileSync(CACHE(dir), "state=DOWN\nts=999\nline=\n");
  const plog = join(dir, "probe-count.txt");
  const r5 = runDoctor(dir, ["check"], { env: { PROBE_LOG: plog } });
  assert.equal(r5.status, 0, r5.stderr);
  assert.ok(existsSync(plog), "a malformed cache line is re-evaluated, never served");
  return dir;
}

test("#2267: a probe setup failure invalidates a fresh OK cache, and when the cache removal itself fails the stale OK is made unusable and never served again", () => {
  const dir = makeAfkDoctorRepo({});
  assert.ok(existsSync(join(dir, "fbin", "mktemp")), "the fixture must link the real mktemp for the stub to delegate to");
  assert.ok(existsSync(join(dir, "fbin", "rm")), "the fixture must link the real rm for the stub to delegate to");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  plistFor(dir, "com.zeta.afk-queue");
  seedCache(dir, { line: "AFK queue OK — launchd:stale-seed · preflight passes | last log 1m" });
  const mktempStub = join(dir, "stub", "mktemp");
  writeFileSync(
    mktempStub,
    [
      "#!/usr/bin/env bash",
      'if [[ -n "${MKTEMP_FAIL_PATTERN:-}" && "${1:-}" == *"$MKTEMP_FAIL_PATTERN"* ]]; then exit 1; fi',
      'exec "$(dirname "$0")/../fbin/mktemp" "$@"',
      "",
    ].join("\n"),
  );
  chmodSync(mktempStub, 0o755);
  const rmStub = join(dir, "stub", "rm");
  writeFileSync(
    rmStub,
    [
      "#!/usr/bin/env bash",
      'if [[ -n "${RM_FAIL_PATTERN:-}" && "$*" == *"$RM_FAIL_PATTERN"* ]]; then exit 1; fi',
      'exec "$(dirname "$0")/../fbin/rm" "$@"',
      "",
    ].join("\n"),
  );
  chmodSync(rmStub, 0o755);
  const plog = join(dir, "probe-count.txt");
  const env = { PROBE_LOG: plog, MKTEMP_FAIL_PATTERN: "afk-doctor-out", RM_FAIL_PATTERN: "afk-doctor.line", AFK_DOCTOR_TTL_SECONDS: "0" };
  const first = runDoctor(dir, ["check"], { env });
  assert.equal(first.status, 1, `the setup failure must block, got ${first.status}\nstdout: ${first.stdout}\nstderr: ${first.stderr}`);
  assert.ok(theLine(first, "setup-fail").startsWith("AFK QUEUE BLOCKED — "), "the verdict must be BLOCKED");
  assert.ok(!existsSync(plog), "the probe must never run");
  const poisoned = readFileSync(CACHE(dir), "utf8");
  assert.ok(!poisoned.includes("state=OK"), `the fresh OK cache must be made unusable when its removal fails, got: ${poisoned}`);
  const second = runDoctor(dir, ["check"], { env });
  assert.equal(second.status, 1, `the recheck must block too, got ${second.status}\nstdout: ${second.stdout}\nstderr: ${second.stderr}`);
  assert.ok(!second.stdout.includes("AFK queue OK"), `the stale OK must never be served, got: ${second.stdout}`);
  assert.ok(theLine(second, "recheck").startsWith("AFK QUEUE BLOCKED — "), "the recheck verdict must still be BLOCKED");
  rmSync(dir, { recursive: true, force: true });
});

test("the OK cache is served verbatim within the TTL and never re-probes; DOWN and BLOCKED are always re-evaluated", () => {
  const dirs = [servedScenario(), freshOkCacheScenario(), expiredScenario(), zeroTtlScenario(), malformedScenario()];
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
