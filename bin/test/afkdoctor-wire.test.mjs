/**
 * wire's write surface: the single discovered scheduler pinned 0600 with the
 * runbook printed, the idempotent short-circuit, the zshrc backup and
 * --unwire restore, and the refusal ladder (nothing to wire, declined, EOF
 * without hanging, multi-candidate choice).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeAfkDoctorRepo, runDoctor } from "./afkdoctor-helpers.mjs";
import { plistFor, launchctlLists, writePin, PIN, ZSHRC, escRe } from "./afkdoctor-state.mjs";

test("wire pins the single discovered scheduler (0600) and offers the hook", () => {
  const dir = makeAfkDoctorRepo({});
  const plistPath = plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r.status, 0, r.stderr);
  const pinContents = readFileSync(PIN(dir), "utf8");
  assert.match(pinContents, /^AFK_SCHEDULER_KIND=launchd\n/);
  assert.match(pinContents, /^AFK_SCHEDULER_LABEL=com\.zeta\.afk-queue$/m);
  assert.match(pinContents, new RegExp(`^AFK_SCHEDULER_PLIST=${escRe(plistPath)}\n`, "m"));
  assert.equal(statSync(PIN(dir)).mode & 0o777, 0o600, "the pin is owner-only");
  const zshrc = readFileSync(ZSHRC(dir), "utf8");
  assert.match(zshrc, /^# afk-doctor #355 — BEGIN \(managed by bin\/afk-doctor\.sh wire; wire --unwire removes this block\)$/m);
  assert.match(zshrc, /^afk_doctor_prompt\(\) \{ .*\/bin\/afk-doctor\.sh check \}$/m);
  assert.match(zshrc, /^precmd_functions\+=\(afk_doctor_prompt\)$/m);
  assert.match(zshrc, /^# afk-doctor #355 — END$/m);
  rmSync(dir, { recursive: true, force: true });
});

test("wire prints the evidence runbook for the operator to paste back", () => {
  const dir = makeAfkDoctorRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /evidence runbook — paste one comment per step on ticket #355:/);
  assert.match(r.stdout, /ZZPROBE_CANARY/);
  rmSync(dir, { recursive: true, force: true });
});

test("wire is idempotent: a current pin short-circuits and the hook block never duplicates", () => {
  const dir = makeAfkDoctorRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r1 = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r1.status, 0, r1.stderr);
  const r2 = runDoctor(dir, ["wire"], { input: "y\n" });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /pin already current \(launchd\) — nothing to wire — re-run bin\/afk-doctor\.sh check to print the line\./);
  const zshrc = readFileSync(ZSHRC(dir), "utf8");
  assert.equal((zshrc.match(/# afk-doctor #355 — BEGIN/g) ?? []).length, 1, "no duplicate hook block");
  rmSync(dir, { recursive: true, force: true });
});

test("wire backs up an existing zshrc before appending and --unwire restores it", () => {
  const dir = makeAfkDoctorRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  writeFileSync(ZSHRC(dir), "export FOO=1\n");
  const r = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r.status, 0, r.stderr);
  const bak = join(dir, "home", ".zshrc.afk-doctor.bak");
  assert.ok(existsSync(bak), "the backup exists");
  assert.equal(readFileSync(bak, "utf8"), "export FOO=1\n", "the backup is the pre-wire content");
  const u = runDoctor(dir, ["wire", "--unwire"]);
  assert.equal(u.status, 0, u.stderr);
  const zshrc = readFileSync(ZSHRC(dir), "utf8");
  assert.equal(zshrc, "export FOO=1\n", "unwire removes exactly the block");
  assert.ok(!zshrc.includes("afk-doctor #355"));
  assert.ok(existsSync(bak), "the backup is kept after unwire");
  assert.match(u.stdout, /prompt hook removed — the zshrc is back to its pre-wire content \(backup kept\) — open a fresh terminal for it to take effect\./);
  rmSync(dir, { recursive: true, force: true });
});

test("wire refuses when nothing names bin/afk.sh", () => {
  const none = makeAfkDoctorRepo({});
  const r0 = runDoctor(none, ["wire"], { input: "" });
  assert.equal(r0.status, 2, r0.stderr);
  assert.match(r0.stderr, /ERROR: nothing to wire — no launchd plist or crontab line names bin\/afk\.sh — enable the scheduler first \(README AFK mode\), then re-run: bin\/afk-doctor\.sh wire\./);
  rmSync(none, { recursive: true, force: true });
});

test("a declined wire writes nothing", () => {
  const decline = makeAfkDoctorRepo({});
  plistFor(decline, "com.zeta.afk-queue");
  launchctlLists(decline, ["com.zeta.afk-queue"]);
  const r1 = runDoctor(decline, ["wire"], { input: "n\n" });
  assert.equal(r1.status, 0, r1.stderr);
  assert.ok(!existsSync(PIN(decline)), "a declined wire writes nothing");
  assert.match(r1.stdout, /aborted — nothing was written — re-run: bin\/afk-doctor\.sh wire when ready\./);
  rmSync(decline, { recursive: true, force: true });
});

test("an EOF wire refuses without hanging", () => {
  const eof = makeAfkDoctorRepo({});
  plistFor(eof, "com.zeta.afk-queue");
  const r2 = runDoctor(eof, ["wire"], { input: "" });
  assert.equal(r2.status, 2, r2.stderr);
  assert.match(r2.stderr, /ERROR: wire is interactive — run it in a terminal: bin\/afk-doctor\.sh wire\./);
  rmSync(eof, { recursive: true, force: true });
});

test("the pin is written even when the hook is declined", () => {
  const skipHook = makeAfkDoctorRepo({});
  plistFor(skipHook, "com.zeta.afk-queue");
  launchctlLists(skipHook, ["com.zeta.afk-queue"]);
  const r3 = runDoctor(skipHook, ["wire"], { input: "y\nn\n" });
  assert.equal(r3.status, 0, r3.stderr);
  assert.ok(existsSync(PIN(skipHook)), "the pin is written even when the hook is declined");
  assert.ok(!existsSync(ZSHRC(skipHook)), "a declined hook leaves no zshrc behind");
  assert.match(r3.stdout, /prompt hook skipped — re-run: bin\/afk-doctor\.sh wire to add it later\./);
  rmSync(skipHook, { recursive: true, force: true });
});

test("a multi-candidate wire writes the picked candidate, and an out-of-range pick refuses", () => {
  const two = makeAfkDoctorRepo({});
  plistFor(two, "com.alpha.afk");
  plistFor(two, "com.beta.afk");
  launchctlLists(two, ["com.alpha.afk", "com.beta.afk"]);
  const r4 = runDoctor(two, ["wire"], { input: "2\ny\ny\n" });
  assert.equal(r4.status, 0, r4.stderr);
  assert.match(readFileSync(PIN(two), "utf8"), /^AFK_SCHEDULER_LABEL=com\.beta\.afk$/m);
  const r5 = runDoctor(two, ["wire", "--unwire"]);
  assert.equal(r5.status, 0, r5.stderr);
  writePin(two, "AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=com.old.afk\n");
  const r6 = runDoctor(two, ["wire"], { input: "9\n" });
  assert.equal(r6.status, 2, r6.stderr);
  assert.match(r6.stderr, /ERROR: pick 1-2 — re-run: bin\/afk-doctor\.sh wire\./);
  rmSync(two, { recursive: true, force: true });
});
