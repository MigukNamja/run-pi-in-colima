/**
 * The BLOCKED verdict family: the probe's first ERROR line served collapsed
 * and truncated, ANSI stripped, the rc surfaced when no ERROR line exists,
 * the watchdog timeout, and the missing or non-executable probe refusing
 * before any state is touched.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fixtureRepo, runDoctor, theLine } from "./afkdoctor-helpers.mjs";
import { presentAt, seedCache, launchctlLists, plistFor, CACHE } from "./afkdoctor-state.mjs";
import { spawnBackstopMs } from "../../harness/lib/spawnbackstop.mjs";

test("BLOCKED surfaces the probe's first ERROR line, collapsed and without the pre-ERROR noise", () => {
  const dir = fixtureRepo({ probe: "die" });
  presentAt(dir);
  seedCache(dir, { age: 100000 });
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "blocked-die");
  assert.equal(line, "AFK QUEUE BLOCKED — ERROR: alpha refused because X … second line ZEDMARKER … third | last log never");
  assert.ok(!existsSync(CACHE(dir)), "a BLOCKED verdict removes any OK cache");
  rmSync(dir, { recursive: true, force: true });
});

test("BLOCKED details are truncated at 200 chars with an ellipsis", () => {
  const dir = fixtureRepo({ probe: "msg" });
  presentAt(dir);
  const msg = "ERROR: " + "a".repeat(150) + "NEEDLE_IN" + "b".repeat(100) + "NEEDLE_OUT";
  const r = runDoctor(dir, ["check"], { env: { PROBE_MSG: msg } });
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "blocked-trunc");
  assert.ok(line.includes("NEEDLE_IN"), "the head of the ERROR line survives");
  assert.ok(!line.includes("NEEDLE_OUT"), "the tail beyond 200 chars is cut");
  assert.ok(line.includes("…"), "the truncation is marked with an ellipsis");
  assert.ok(line.length <= 260, `the whole line stays bounded, got ${line.length}`);
  rmSync(dir, { recursive: true, force: true });
});

test("the colorized launcher ERROR prefix is handled: ANSI escapes are stripped before the detail is served", () => {
  const dir = fixtureRepo({ probe: "msg" });
  presentAt(dir);
  const msg = "\u001b[31mERROR:\u001b[0m the daemon refused — repair it";
  const r = runDoctor(dir, ["check"], { env: { PROBE_MSG: msg } });
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "blocked-ansi");
  assert.equal(line, "AFK QUEUE BLOCKED — ERROR: the daemon refused — repair it | last log never");
  rmSync(dir, { recursive: true, force: true });
});

test("a probe that dies without an ERROR line is BLOCKED with the rc, never DOWN, never silent", () => {
  const dir = fixtureRepo({ probe: "signal" });
  presentAt(dir);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  assert.match(theLine(r, "blocked-signal"), /^AFK QUEUE BLOCKED — preflight probe failed \(rc 143, no ERROR line\) \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("a hanging probe is BLOCKED by the watchdog, not a pass — and the doctor still returns", () => {
  const dir = fixtureRepo({ probe: "slow" });
  presentAt(dir);
  const t0 = Date.now();
  const r = runDoctor(dir, ["check"], { env: { AFK_DOCTOR_PROBE_TIMEOUT: "1" }, timeout: spawnBackstopMs() });
  const took = Date.now() - t0;
  assert.equal(r.status, 1, r.stderr);
  assert.match(theLine(r, "blocked-timeout"), /^AFK QUEUE BLOCKED — preflight probe timed out \(1s — AFK_DOCTOR_PROBE_TIMEOUT\) — preflight did not return in time — re-run: bin\/afk-doctor\.sh check once the host settles\. \| last log never$/);
  assert.ok(took < 10000, `the watchdog must return the doctor promptly, took ${took}ms`);
  rmSync(dir, { recursive: true, force: true });
});

test("a missing or non-executable probe is BLOCKED with the init-repo remedy, before any state is touched", () => {
  const missing = fixtureRepo({});
  launchctlLists(missing, ["com.zeta.afk-queue"]);
  plistFor(missing, "com.zeta.afk-queue");
  rmSync(join(missing, "bin", "afk.sh"));
  const r1 = runDoctor(missing, ["check"]);
  assert.equal(r1.status, 1, r1.stderr);
  assert.match(theLine(r1, "blocked-missing"), /^AFK QUEUE BLOCKED — probe unavailable: bin\/afk\.sh missing — run bin\/init-repo\.sh to provision the launchers\. \| last log never$/);

  const inert = fixtureRepo({});
  launchctlLists(inert, ["com.zeta.afk-queue"]);
  plistFor(inert, "com.zeta.afk-queue");
  chmodSync(join(inert, "bin", "afk.sh"), 0o644);
  const r2 = runDoctor(inert, ["check"]);
  assert.equal(r2.status, 1, r2.stderr);
  assert.match(theLine(r2, "blocked-notexec"), /^AFK QUEUE BLOCKED — probe unavailable: bin\/afk\.sh is not executable — run bin\/init-repo\.sh to provision the launchers\. \| last log never$/);
  rmSync(missing, { recursive: true, force: true });
  rmSync(inert, { recursive: true, force: true });
});
