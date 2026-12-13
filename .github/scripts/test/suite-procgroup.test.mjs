import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { killGroup, treeKill } from "../suite-procgroup.mjs";
import { readProcs } from "../domainslib/procsample.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitForGone = async (pid, limitMs) => {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await sleep(10);
  }
  return alive(pid) === false;
};

const spawnShardWithDescendant = async (pidFile) => {
  const shard = spawn(
    process.execPath,
    ["-e", `const {spawn}=require("node:child_process");`
      + `const kid=spawn(process.execPath,["-e","setTimeout(()=>{},120000)"],{stdio:"ignore"});`
      + `require("node:fs").writeFileSync(${JSON.stringify(pidFile)},String(kid.pid));`
      + `setTimeout(()=>{},120000);`],
    { stdio: "ignore" },
  );
  const end = Date.now() + 5000;
  while (!existsSync(pidFile) && Date.now() < end) await sleep(10);
  assert.ok(existsSync(pidFile), `the shard never wrote ${JSON.stringify(pidFile)} naming its descendant; without that pid there is no descendant to assert on, and reading it here would throw instead of failing the test`);
  return { shard, descendant: Number(readFileSync(pidFile, "utf8")) };
};

test("treeKill signals the shard's whole tree, not just the shard", async () => {
  const dir = mkdtempSync(join(tmpdir(), "procgroup-"));
  try {
    const pidFile = join(dir, "descendant.pid");
    const { shard, descendant } = await spawnShardWithDescendant(pidFile);
    const table = readProcs();
    const before = treeKill(shard.pid, "SIGKILL", table);
    assert.ok(before.signalled >= 2, `treeKill signalled ${before.signalled} members of pid ${shard.pid}'s tree; the shard and its descendant are both in it, so a count below two means the walk stopped at the root and the descendant was never signalled`);
    assert.equal(before.alreadyGone, 0, `treeKill reported ${before.alreadyGone} of pid ${shard.pid}'s members as already gone while the shard was plainly alive; a refusal counted there would let the walk skip a member it should have signalled`);
    assert.ok(await waitForGone(descendant, 5000), `descendant ${descendant} survived treeKill; it runs a 120s timer, so a live process here means the kill did not reach it`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a null table kills nothing and says so, because the platform gave no listing", () => {
  const r = treeKill(process.pid, "SIGKILL", null);
  assert.deepEqual(r, { signalled: 0, alreadyGone: 0 }, `treeKill handed a null table answered ${JSON.stringify(r)}; null means no listing exists, and a non-zero count would claim members were signalled when the walk never saw one`);
});

test("killGroup leaves no descendant of the shard running", async () => {
  const dir = mkdtempSync(join(tmpdir(), "procgroup-kg-"));
  try {
    const pidFile = join(dir, "descendant.pid");
    const { shard, descendant } = await spawnShardWithDescendant(pidFile);
    killGroup(shard);
    assert.ok(await waitForGone(descendant, 5000), `descendant ${descendant} outlived killGroup of shard ${shard.pid}; the shard is signalled either way, so a live descendant is the group kill falling back to the shard alone`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});