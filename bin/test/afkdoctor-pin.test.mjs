/**
 * The wire pin's contract on the check path: a pinned cron line held verbatim
 * is OK while commented-out, replaced and gone pins degrade with the named
 * remedy, and an unparsable pin is DOWN with the reason — never sourced,
 * never a crash.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { makeAfkDoctorRepo, runDoctor, theLine } from "./afkdoctor-helpers.mjs";
import { seedCrontab, writePin, escRe } from "./afkdoctor-state.mjs";

test("a pinned cron line present verbatim is OK; commented out or replaced degrades with the named remedy", () => {
  const good = makeAfkDoctorRepo({});
  let schedule = `*/5 * * * * ${join(good, "bin", "afk.sh")}`;
  seedCrontab(good, [schedule]);
  writePin(good, `AFK_SCHEDULER_KIND=cron\nAFK_SCHEDULER_CRON_MATCH=${schedule}\n`);
  const ok = runDoctor(good, ["check"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(theLine(ok, "pinned-cron-ok"), /^AFK queue OK — cron:\*\/5 \* \* \* \* · preflight passes \| last log never$/);

  const paused = makeAfkDoctorRepo({});
  schedule = `*/5 * * * * ${join(paused, "bin", "afk.sh")}`;
  seedCrontab(paused, [`# ${schedule}`]);
  writePin(paused, `AFK_SCHEDULER_KIND=cron\nAFK_SCHEDULER_CRON_MATCH=${schedule}\n`);
  const down1 = runDoctor(paused, ["check"]);
  assert.equal(down1.status, 1, down1.stderr);
  assert.match(theLine(down1, "pinned-cron-paused"), /^AFK QUEUE DOWN — pinned cron line commented out — resume: crontab -e \| last log never$/);

  const replaced = makeAfkDoctorRepo({});
  schedule = `*/5 * * * * ${join(replaced, "bin", "afk.sh")}`;
  const other = `10 * * * * ${join(replaced, "bin", "afk.sh")}`;
  seedCrontab(replaced, [other]);
  writePin(replaced, `AFK_SCHEDULER_KIND=cron\nAFK_SCHEDULER_CRON_MATCH=${schedule}\n`);
  const down2 = runDoctor(replaced, ["check"]);
  assert.equal(down2.status, 1, down2.stderr);
  assert.match(theLine(down2, "pinned-cron-replaced"), new RegExp(`^AFK QUEUE DOWN — pinned cron schedule not present; discovery found: ${escRe(other)} — re-run: bin/afk-doctor\\.sh wire to re-point the pin\\. \\| last log never$`));

  const gone = makeAfkDoctorRepo({});
  schedule = `*/5 * * * * ${join(gone, "bin", "afk.sh")}`;
  seedCrontab(gone, []);
  writePin(gone, `AFK_SCHEDULER_KIND=cron\nAFK_SCHEDULER_CRON_MATCH=${schedule}\n`);
  const down3 = runDoctor(gone, ["check"]);
  assert.equal(down3.status, 1, down3.stderr);
  assert.match(theLine(down3, "pinned-cron-gone"), /^AFK QUEUE DOWN — pinned cron schedule not present — re-run: bin\/afk-doctor\.sh wire to re-point the pin\. \| last log never$/);
  for (const d of [good, paused, replaced, gone]) rmSync(d, { recursive: true, force: true });
});

test("an unparsable pin is DOWN with the reason and the re-wire remedy — never sourced, never a crash", () => {
  const invalidPin = (content, pattern) => {
    const dir = makeAfkDoctorRepo({});
    writePin(dir, content);
    const r = runDoctor(dir, ["check"]);
    assert.equal(r.status, 1, `${content}: expected exit 1, got ${r.status}: ${r.stderr}`);
    assert.match(theLine(r, "invalid-pin"), pattern);
    rmSync(dir, { recursive: true, force: true });
  };
  invalidPin("AFK_SCHEDULER_KIND=systemd\n", /invalid pin \(pin has unknown AFK_SCHEDULER_KIND 'systemd'\) — re-run: bin\/afk-doctor\.sh wire/);
  invalidPin("AFK_SCHEDULER_KIND=launchd\n", /invalid pin \(pin says launchd but has no AFK_SCHEDULER_LABEL\) — re-run: bin\/afk-doctor\.sh wire/);
  invalidPin("AFK_SCHEDULER_KIND=cron\n", /invalid pin \(pin says cron but has no AFK_SCHEDULER_CRON_MATCH\) — re-run: bin\/afk-doctor\.sh wire/);
  invalidPin("AFK_SCHEDULER_KIND=launchd\nAFK_SCHEDULER_LABEL=x\nNOT_A_KNOWN_KEY=y\n", /invalid pin \(pin file has unknown key 'NOT_A_KNOWN_KEY'\) — re-run: bin\/afk-doctor\.sh wire/);
  invalidPin("just some prose\n", /invalid pin \(pin file has a line that is not KEY=VALUE\) — re-run: bin\/afk-doctor\.sh wire/);
});
