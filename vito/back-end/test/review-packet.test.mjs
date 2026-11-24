import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../src/review-packet.mjs";
import { readItems } from "../src/promptbox-store.mjs";
import { makeSteward, request, seedRecord } from "./server-fixture.mjs";

const sh = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

async function rig(status = "review") {
  const root = mkdtempSync(join(tmpdir(), "review-"));
  sh(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "base\n");
  sh(root, "add", "."); sh(root, "commit", "-qm", "base");
  sh(root, "checkout", "-qb", "b");
  writeFileSync(join(root, "n.txt"), "x\n");
  sh(root, "add", "."); sh(root, "commit", "-qm", "work");
  sh(root, "checkout", "-q", "main");
  const runs = join(root, "runs");
  const steward = makeSteward({ runsDir: runs, mode: "hang" });
  steward.config.repoRoot = root;
  const { port } = await steward.listen();
  seedRecord(runs, "r1", status, { branch: "b", summary: "added n.txt", gates: [{ name: "gate", ok: true }], assumptions: ["n.txt is new"] });
  const decide = (body) => request(port, "POST", "/api/vito/managers/r1/decision", { body: JSON.stringify({ taskId: "r1", ...body }) });
  return { root, runs, steward, port, decide };
}

test("a finished run yields a packet with summary, diff, gates, assumptions and the three decisions", async () => {
  const { steward, port } = await rig();
  try {
    const res = await request(port, "GET", "/api/vito/runs/r1/promptbox/review");
    assert.equal(res.status, 200);
    const packet = JSON.parse(res.text);
    assert.equal(packet.summary, "added n.txt");
    assert.match(packet.diff.patch, /n\.txt/);
    assert.match(packet.diff.stat, /n\.txt/);
    assert.deepEqual(packet.gates, [{ name: "gate", ok: true }]);
    assert.deepEqual(packet.assumptions, ["n.txt is new"]);
    assert.deepEqual(packet.decisions, ["accept", "revise", "discard"]);
  } finally {
    await steward.close();
  }
});

test("a run that is not finished has no packet and cannot be decided", async () => {
  const { steward, port, decide } = await rig("running");
  try {
    assert.equal((await request(port, "GET", "/api/vito/runs/r1/promptbox/review")).status, 409);
    assert.equal((await decide({ action: "accept" })).status, 409);
  } finally {
    await steward.close();
  }
});

test("accept records the decision and leaves main and the branch alone", async () => {
  const { steward, root, runs, decide } = await rig();
  try {
    const before = sh(root, "rev-parse", "main");
    assert.equal((await decide({ action: "accept" })).status, 200);
    assert.equal(sh(root, "rev-parse", "main"), before);
    assert.ok(sh(root, "rev-parse", "--verify", "b"));
    assert.equal(readItems(runs, "r1").at(-1).body.decision, "accept");
  } finally {
    await steward.close();
  }
});

test("revise steers the same run and branch with the feedback", async () => {
  const { steward, runs, decide } = await rig();
  try {
    assert.equal((await decide({ action: "revise" })).status, 400);
    const res = await decide({ action: "revise", feedback: "also add a test" });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.text).branch, "b");
    assert.match(readFileSync(join(runs, "r1", "steer.ndjson"), "utf8"), /also add a test/);
    assert.deepEqual(JSON.parse(readFileSync(join(runs, "r1", "record.json"), "utf8")).status, "running");
  } finally {
    await steward.close();
  }
});

test("discard removes the branch and worktree", async () => {
  const { steward, root, runs, decide } = await rig();
  try {
    const wt = join(root, "tmp", "wt");
    sh(root, "worktree", "add", wt, "b");
    const record = JSON.parse(readFileSync(join(runs, "r1", "record.json"), "utf8"));
    writeFileSync(join(runs, "r1", "record.json"), JSON.stringify({ ...record, worktree: wt }));
    assert.equal((await decide({ action: "discard" })).status, 200);
    assert.equal(existsSync(wt), false);
    assert.doesNotMatch(sh(root, "worktree", "list"), /tmp\/wt/);
    assert.throws(() => sh(root, "rev-parse", "--verify", "refs/heads/b"));
    assert.equal(JSON.parse(readFileSync(join(runs, "r1", "record.json"), "utf8")).branch, null);
  } finally {
    await steward.close();
  }
});
