/**
 * wire's candidate and prompt surface: every candidate listed with its state
 * and each valid pick writing its kind, the confirm prompt's accepted
 * answers, the single-candidate auto-select, the hook marker short-circuit,
 * the cron pin held verbatim and the calm no-op unwire.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeAfkDoctorRepo, runDoctor } from "./afkdoctor-helpers.mjs";
import { plistFor, launchctlLists, seedCrontab, PIN, ZSHRC, escRe } from "./afkdoctor-state.mjs";

function candidateDir() {
  const dir = makeAfkDoctorRepo({});
  const alphaPlist = plistFor(dir, "com.alpha.afk");
  plistFor(dir, "com.beta.afk");
  launchctlLists(dir, ["com.alpha.afk", "com.beta.afk"]);
  const schedule = `*/9 4 * * * ${join(dir, "bin", "afk.sh")} >> /dev/null 2>&1`;
  seedCrontab(dir, [schedule]);
  return { dir, alphaPlist, schedule };
}

test("wire lists every candidate with its state and prompts for a pick", () => {
  const { dir, schedule } = candidateDir();
  try {
    const r1 = runDoctor(dir, ["wire"], { input: "1\ny\ny\n" });
    assert.equal(r1.status, 0, r1.stderr);
    assert.match(r1.stdout, /^1\) launchd com\.alpha\.afk \(loaded\)$/m);
    assert.match(r1.stdout, /^2\) launchd com\.beta\.afk \(loaded\)$/m);
    assert.match(r1.stdout, new RegExp(`^3\\) cron ${escRe(schedule)} \\(loaded\\)$`, "m"));
    assert.match(r1.stdout, /^wire which one\? \[1-3\]$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("picks 1 and 2 each write their own candidate's launchd pin", () => {
  const { dir, alphaPlist } = candidateDir();
  try {
    const r1 = runDoctor(dir, ["wire"], { input: "1\ny\ny\n" });
    assert.equal(r1.status, 0, r1.stderr);
    const pinContents = readFileSync(PIN(dir), "utf8");
    assert.match(pinContents, /^AFK_SCHEDULER_KIND=launchd$/m);
    assert.match(pinContents, /^AFK_SCHEDULER_LABEL=com\.alpha\.afk$/m);
    assert.match(pinContents, new RegExp(`^AFK_SCHEDULER_PLIST=${escRe(alphaPlist)}$`, "m"));
    rmSync(PIN(dir));
    const r2 = runDoctor(dir, ["wire"], { input: "2\ny\n" });
    assert.equal(r2.status, 0, r2.stderr);
    const again = readFileSync(PIN(dir), "utf8");
    assert.match(again, /^AFK_SCHEDULER_LABEL=com\.beta\.afk$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pick 3 writes the cron match and carries no label and no plist", () => {
  const { dir, schedule } = candidateDir();
  try {
    const r3 = runDoctor(dir, ["wire"], { input: "3\ny\n" });
    assert.equal(r3.status, 0, r3.stderr);
    const pinContents = readFileSync(PIN(dir), "utf8");
    assert.match(pinContents, /^AFK_SCHEDULER_KIND=cron$/m);
    assert.match(pinContents, new RegExp(`^AFK_SCHEDULER_CRON_MATCH=${escRe(schedule)}$`, "m"));
    assert.ok(!pinContents.includes("AFK_SCHEDULER_LABEL"), "a cron pin carries no label");
    assert.ok(!pinContents.includes("AFK_SCHEDULER_PLIST"), "a cron pin carries no plist");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a non-numeric, an out-of-range or an EOF pick refuses and writes nothing", () => {
  const { dir } = candidateDir();
  try {
    const bad = runDoctor(dir, ["wire"], { input: "abc\ny\n" });
    assert.equal(bad.status, 2, bad.stderr);
    assert.match(bad.stderr, /ERROR: pick 1-3 — re-run: bin\/afk-doctor\.sh wire\./);
    assert.ok(!existsSync(PIN(dir)), "a refused pick writes nothing");
    const oob = runDoctor(dir, ["wire"], { input: "9\n" });
    assert.equal(oob.status, 2, oob.stderr);
    assert.match(oob.stderr, /ERROR: pick 1-3 — re-run: bin\/afk-doctor\.sh wire\./);
    assert.ok(!existsSync(PIN(dir)), "an out-of-range pick writes nothing");
    const gone = runDoctor(dir, ["wire"], { input: "" });
    assert.equal(gone.status, 2, gone.stderr);
    assert.match(gone.stderr, /ERROR: wire is interactive — run it in a terminal: bin\/afk-doctor\.sh wire\./);
    assert.ok(!existsSync(PIN(dir)), "an EOF pick writes nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the confirm prompt accepts Y, yes and YES like y; n aborts without writing", () => {
  const accepts = (answer) => {
    const dir = makeAfkDoctorRepo({});
    plistFor(dir, "com.zeta.afk-queue");
    launchctlLists(dir, ["com.zeta.afk-queue"]);
    const r = runDoctor(dir, ["wire"], { input: `${answer}\nn\n` });
    assert.equal(r.status, 0, `${answer}: ${r.stderr}`);
    assert.match(readFileSync(PIN(dir), "utf8"), /^AFK_SCHEDULER_KIND=launchd$/m);
    assert.ok(!existsSync(ZSHRC(dir)), `${answer}: the hook was declined`);
    rmSync(dir, { recursive: true, force: true });
  };
  accepts("Y");
  accepts("yes");
  accepts("YES");
  const decline = makeAfkDoctorRepo({});
  plistFor(decline, "com.zeta.afk-queue");
  launchctlLists(decline, ["com.zeta.afk-queue"]);
  const r = runDoctor(decline, ["wire"], { input: "n\n" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(PIN(decline)), "n writes nothing");
  assert.match(r.stdout, /aborted — nothing was written — re-run: bin\/afk-doctor\.sh wire when ready\./);
  rmSync(decline, { recursive: true, force: true });
});

test("exactly one candidate is auto-selected without a selection prompt; a promptless re-run says pin already current", () => {
  const dir = makeAfkDoctorRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r1 = runDoctor(dir, ["wire"], { input: "y\n" });
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, /discovered exactly one AFK scheduler:/);
  assert.match(readFileSync(PIN(dir), "utf8"), /^AFK_SCHEDULER_LABEL=com\.zeta\.afk-queue$/m);
  assert.match(r1.stdout, /prompt hook skipped — re-run: bin\/afk-doctor\.sh wire to add it later\./);
  const r2 = runDoctor(dir, ["wire"], { input: "" });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /pin already current \(launchd\) — nothing to wire — re-run bin\/afk-doctor\.sh check to print the line\./);
  rmSync(dir, { recursive: true, force: true });
});

test("the hook prompt with the marker already present leaves it as is, without prompting, and never duplicates", () => {
  const dir = makeAfkDoctorRepo({});
  plistFor(dir, "com.zeta.afk-queue");
  launchctlLists(dir, ["com.zeta.afk-queue"]);
  const r1 = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r1.status, 0, r1.stderr);
  rmSync(PIN(dir));
  const r2 = runDoctor(dir, ["wire"], { input: "y\n" });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /prompt hook already present — leaving it as is\./);
  assert.ok(!r2.stdout.includes("Add the zsh prompt hook now?"), "no hook prompt is asked when the marker is present");
  const zshrc = readFileSync(ZSHRC(dir), "utf8");
  assert.equal((zshrc.match(/# afk-doctor #355 — BEGIN/g) ?? []).length, 1, "the block is never duplicated");
  assert.ok(existsSync(PIN(dir)), "the re-wire still writes the pin");
  rmSync(dir, { recursive: true, force: true });
});

test("wire pins a cron line verbatim as the match fragment", () => {
  const dir = makeAfkDoctorRepo({});
  const schedule = `*/7 3-5 * * * ${join(dir, "bin", "afk.sh")}`;
  seedCrontab(dir, [schedule]);
  const r = runDoctor(dir, ["wire"], { input: "y\ny\n" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(PIN(dir), "utf8"), new RegExp(`^AFK_SCHEDULER_CRON_MATCH=${escRe(schedule)}$`, "m"));
  rmSync(dir, { recursive: true, force: true });
});

test("wire --unwire with nothing wired is a calm no-op; wire rejects unknown arguments", () => {
  const dir = makeAfkDoctorRepo({});
  const r = runDoctor(dir, ["wire", "--unwire"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no afk-doctor hook block in the zshrc — nothing to remove — re-run: bin\/afk-doctor\.sh wire to add one\./);
  const r2 = runDoctor(dir, ["wire", "bogus"]);
  assert.equal(r2.status, 2, r2.stderr);
  assert.match(r2.stderr, /ERROR: wire takes no argument other than --unwire — re-run bin\/afk-doctor\.sh wire\./);
  rmSync(dir, { recursive: true, force: true });
});
