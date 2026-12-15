/**
 * The check state machine over the stubbed machine: the host-only guard, the
 * DOWN verdicts (nothing wired, paused launchd, paused cron), the OK verdicts
 * (launchd and cron, with the unpinned flag and the cache write), the
 * ambiguity refusal and the pin's authority (pinned OK, the three stale-pin
 * degradations).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeAfkDoctorRepo, runDoctor, theLine } from "./afkdoctor-helpers.mjs";
import { plistFor, launchctlLists, seedCrontab, writePin, CACHE } from "./afkdoctor-state.mjs";

test("check on a machine with no launchctl and no crontab prints one host-only line and exits 2", () => {
  const dir = makeAfkDoctorRepo({ mechanisms: [] });
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 2, `expected exit 2, got ${r.status}: ${r.stderr}`);
  const line = theLine(r, "host-only");
  assert.match(line, /^AFK doctor: host-only — /);
  assert.match(r.stderr, /^\s*$/, "the host-only guard is quiet on stderr");
  rmSync(dir, { recursive: true, force: true });
});

test("check with nothing wired and nothing discovered prints DOWN with the wire remedy, exit 1, never cached", () => {
  const dir = makeAfkDoctorRepo({});
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, `expected exit 1, got ${r.status}: ${r.stderr}`);
  const line = theLine(r, "down-nothing");
  assert.match(line, /^AFK QUEUE DOWN — no AFK scheduler found \(no launchd plist or crontab line names bin\/afk\.sh\) — enable one \(README AFK mode\), then re-run: bin\/afk-doctor\.sh wire\. \| last log never$/);
  assert.ok(!existsSync(CACHE(dir)), "a DOWN verdict is never cached");
  rmSync(dir, { recursive: true, force: true });
});

test("check names the paused-launchd remedy with the plist path and a literal $(id -u) for the owner to paste", () => {
  const dir = makeAfkDoctorRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, []);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "paused-launchd");
  assert.match(line, /^AFK QUEUE DOWN — AFK scheduler not loaded — resume: launchctl bootstrap gui\/\$\(id -u\) .*\/com\.zeta\.afk-queue\.plist \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("check names the paused-cron remedy with crontab -e", () => {
  const dir = makeAfkDoctorRepo({});
  seedCrontab(dir, [`# 30 2 * * * ${join(dir, "bin", "afk.sh")}`]);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "paused-cron");
  assert.match(line, /^AFK QUEUE DOWN — AFK cron line commented out — resume: crontab -e \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("check on exactly one loaded launchd scheduler prints the OK line with the unpinned flag and caches it", () => {
  const dir = makeAfkDoctorRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 0, r.stderr);
  const line = theLine(r, "ok-unpinned");
  assert.equal(line, `AFK queue OK — launchd:com.zeta.afk-queue · unpinned — run: bin/afk-doctor.sh wire · preflight passes | last log never`);
  assert.ok(existsSync(CACHE(dir)), "an OK verdict is cached");
  assert.match(readFileSync(CACHE(dir), "utf8"), /^state=OK\nts=\d+\nline=/);
  rmSync(dir, { recursive: true, force: true });
});

test("check on exactly one loaded cron scheduler prints the schedule as the target", () => {
  const dir = makeAfkDoctorRepo({});
  seedCrontab(dir, [`*/5 * * * * ${join(dir, "bin", "afk.sh")} >> /dev/null 2>&1`]);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 0, r.stderr);
  const line = theLine(r, "ok-cron");
  assert.equal(line, `AFK queue OK — cron:*/5 * * * * · unpinned — run: bin/afk-doctor.sh wire · preflight passes | last log never`);
  rmSync(dir, { recursive: true, force: true });
});

test("check with two loaded schedulers refuses to guess and names both", () => {
  const dir = makeAfkDoctorRepo({});
  plistFor(dir, "com.alpha.afk");
  plistFor(dir, "com.beta.afk");
  launchctlLists(dir, ["com.alpha.afk", "com.beta.afk"]);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "ambiguous");
  assert.match(line, /^AFK QUEUE DOWN — 2 loaded AFK schedulers \(com\.alpha\.afk, com\.beta\.afk\) — refusing to guess — re-run: bin\/afk-doctor\.sh wire to pin one\. \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("the pin is authoritative: a pinned-and-loaded scheduler is OK even with the plist absent", () => {
  const dir = makeAfkDoctorRepo({});
  launchctlLists(dir, ["com.pinned.afk"]);
  writePin(dir, "AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=com.pinned.afk\n");
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 0, r.stderr);
  const line = theLine(r, "pinned-ok");
  assert.equal(line, "AFK queue OK — launchd:com.pinned.afk · preflight passes | last log never");
  rmSync(dir, { recursive: true, force: true });
});

test("a stale launchd pin with a different loaded scheduler degrades to DOWN with discovery named, never a false OK", () => {
  const dir = makeAfkDoctorRepo({});
  plistFor(dir, "com.old.afk");
  plistFor(dir, "com.new.afk");
  launchctlLists(dir, ["com.new.afk"]);
  writePin(dir, "AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=com.old.afk\n");
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "stale-pin");
  assert.match(line, /^AFK QUEUE DOWN — pinned com\.old\.afk not loaded; discovery found com\.new\.afk loaded — re-run: bin\/afk-doctor\.sh wire to re-point the pin\. \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("a stale launchd pin whose plist is still on disk gets the resume command", () => {
  const dir = makeAfkDoctorRepo({});
  plistFor(dir, "com.old.afk");
  launchctlLists(dir, []);
  writePin(dir, `AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=com.old.afk\n`);
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  const line = theLine(r, "stale-pin-plist");
  assert.match(line, /^AFK QUEUE DOWN — pinned com\.old\.afk not loaded — resume: launchctl bootstrap gui\/\$\(id -u\) .*\/com\.old\.afk\.plist \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("a stale launchd pin with nothing anywhere gets the re-wire remedy", () => {
  const dir = makeAfkDoctorRepo({});
  launchctlLists(dir, []);
  writePin(dir, "AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=com.old.afk\n");
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 1, r.stderr);
  assert.match(theLine(r, "stale-pin-gone"), /^AFK QUEUE DOWN — pinned com\.old\.afk not loaded — re-run: bin\/afk-doctor\.sh wire to re-point the pin\. \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});

test("the doctor wraps the real launchers: an OK probe fixture goes all the way to the OK line through check", () => {
  const dir = makeAfkDoctorRepo({ real: true });
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  plistFor(dir, "com.zeta.afk-queue");
  const r = runDoctor(dir, ["check"]);
  assert.equal(r.status, 0, `the doctor over the real launcher stack: ${r.stderr}`);
  assert.match(theLine(r, "doctor-real"), /^AFK queue OK — launchd:com\.zeta\.afk-queue · unpinned — run: bin\/afk-doctor\.sh wire · preflight passes \| last log never$/);
  rmSync(dir, { recursive: true, force: true });
});
