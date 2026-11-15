/**
 * the landed-subjects git fact spawns once per invocation, not once per pick
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fixture, fakeGh, fakeRun, runQ,
} from "./afkqueue-helpers.mjs";

test("#484 hoist: the landed-subjects git fact spawns once per invocation, not once per pick (spawns counted, not timed)", async () => {
  const h = fixture();
  try {
    const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const shimDir = mkdtempSync(join(tmpdir(), "afkqueue-gitshim-"));
    const spawnLog = join(shimDir, "spawns.log");
    writeFileSync(
      join(shimDir, "git"),
      ["#!/bin/sh", `printf '%s\\n' "$*" >> ${JSON.stringify(spawnLog)}`, `exec ${JSON.stringify(realGit)} "$@"`, ""].join("\n"),
    );
    chmodSync(join(shimDir, "git"), 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${shimDir}:${prevPath}`;
    try {
      const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
      const prompts = [];
      const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
      const { r, err } = await runQ(h, { gh, run });
      assert.equal(r.exitCode, 0, err);
      assert.equal(prompts.length, 2, "two ticket sessions ran, so the pick ran three times");
      assert.deepEqual(gh.closes.map((c) => c.number), [260, 261], "the invocation's own landings still close and never re-pick");
      const landedReads = readFileSync(spawnLog, "utf8").split("\n").filter((l) => /^log --format=%s -n\d+ HEAD$/.test(l));
      assert.equal(landedReads.length, 1, `the landed-subjects fact is one subprocess per invocation, not one per pick (got ${landedReads.length})`);
    } finally {
      process.env.PATH = prevPath;
      rmSync(shimDir, { recursive: true, force: true });
    }
  } finally {
    h.cleanup();
  }
});
