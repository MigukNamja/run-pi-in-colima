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

const TICKETS = [{ number: 260, title: "a" }, { number: 261, title: "b" }];

const SESSION_FAILURE = /AFK run rejected: |retrying the same ticket|it stays open/;

function gitShim({ failFirstMatching = null } = {}) {
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  const dir = mkdtempSync(join(tmpdir(), "afkqueue-gitshim-"));
  const lines = ["#!/bin/sh", `printf '%s\\n' "$*" >> ${JSON.stringify(join(dir, "spawns.log"))}`];
  if (failFirstMatching !== null) {
    lines.push(
      `if printf '%s' "$*" | grep -qF ${JSON.stringify(failFirstMatching)}; then`,
      `n=$(( $(cat ${JSON.stringify(join(dir, "faults"))} 2>/dev/null || echo 0) + 1 ))`,
      `echo $n > ${JSON.stringify(join(dir, "faults"))}`,
      '[ "$n" -gt 1 ] || { echo "transient git failure" >&2; exit 1; }',
      "fi",
    );
  }
  lines.push(`exec ${JSON.stringify(realGit)} "$@"`, "");
  writeFileSync(join(dir, "git"), lines.join("\n"));
  chmodSync(join(dir, "git"), 0o755);
  return dir;
}

function onPath(dir) {
  const prev = process.env.PATH;
  process.env.PATH = `${dir}:${prev}`;
  return () => {
    process.env.PATH = prev;
  };
}

const agentCommit = (h) => (p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`);

async function faultyTwoTickets({ sessionRetries }) {
  const h = fixture();
  const dir = gitShim({ failFirstMatching: "checkout -q -b afk/staging" });
  const restore = onPath(dir);
  try {
    const gh = fakeGh({ issues: TICKETS });
    const prompts = [];
    const run = fakeRun(h, [agentCommit(h)], prompts);
    const { r, err } = await runQ(h, { gh, run, sessionRetries });
    return { prompts, closes: gh.closes.map((c) => c.number), summary: r.summary, err };
  } finally {
    restore();
    rmSync(dir, { recursive: true, force: true });
    h.cleanup();
  }
}

test("#484 hoist: the landed-subjects git fact spawns once per invocation, not once per pick (spawns counted, not timed)", async () => {
  const h = fixture();
  try {
    const shimDir = gitShim();
    const restore = onPath(shimDir);
    try {
      const spawnLog = join(shimDir, "spawns.log");
      const gh = fakeGh({ issues: TICKETS });
      const prompts = [];
      const run = fakeRun(h, [agentCommit(h)], prompts);
      const { r, err } = await runQ(h, { gh, run, sessionRetries: 0 });
      assert.equal(r.exitCode, 0, err);
      assert.doesNotMatch(err, SESSION_FAILURE, `no session was rejected, retried or left open — a session failure here is this run's cause, not a pick-count mystery\n${err}`);
      assert.equal(prompts.length, 2, "two ticket sessions ran, so the pick ran three times");
      assert.deepEqual(gh.closes.map((c) => c.number), [260, 261], "the invocation's own landings still close and never re-pick");
      const landedReads = readFileSync(spawnLog, "utf8").split("\n").filter((l) => /^log --format=%s -n\d+ HEAD$/.test(l));
      assert.equal(landedReads.length, 1, `the landed-subjects fact is one subprocess per invocation, not one per pick (got ${landedReads.length})`);
    } finally {
      restore();
      rmSync(shimDir, { recursive: true, force: true });
    }
  } finally {
    h.cleanup();
  }
});

test("#1417 a transient git failure inside the session's own commit is what made the third pick, and pinning the retry count removes it", async () => {
  delete process.env.AFK_SESSION_RETRIES;
  try {
    const ambient = await faultyTwoTickets({ sessionRetries: undefined });
    assert.equal(ambient.prompts.length, 3, `AFK_SESSION_RETRIES unset, so runQueue's own default retry count (2) re-picks the failed ticket — the third pick the contended run reported; a different default changes this count\n${ambient.err}`);
    assert.match(ambient.err, /retrying the same ticket \(attempt 2 of 3\)/, "the retry line names the count the default gave");
    assert.deepEqual(ambient.closes, [260, 261], "the run still lands and closes both tickets, so the miscount was the only symptom");

    const pinned = await faultyTwoTickets({ sessionRetries: 0 });
    assert.equal(pinned.prompts.length, 2, "with the retry count pinned the pick count is a pure function of the fixture");
    assert.equal(pinned.summary.failed, 1, "the fault is a failure, not a phantom pick");
    assert.deepEqual(pinned.closes, [261], "the failed ticket stays open, so the run reports its cause instead of miscounting picks");
  } finally {
    const prevRetries = process.env.AFK_SESSION_RETRIES;
    if (prevRetries === undefined) delete process.env.AFK_SESSION_RETRIES;
    else process.env.AFK_SESSION_RETRIES = prevRetries;
  }
});
