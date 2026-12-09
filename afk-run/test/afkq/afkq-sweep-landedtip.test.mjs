import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepMergeBlockedBugs } from "../../src/afkq/afkq-sweep.mjs";
import { MERGE_BLOCKED_TAG } from "../../src/afkbugbody.mjs";

const FOREIGN_TIP = "f".repeat(40);

export class Sink {
  lines = [];

  write(line) {
    this.lines.push(String(line));
  }

  get text() {
    return this.lines.join("\n");
  }
}

function repoWithTwoCommits() {
  const root = mkdtempSync(join(tmpdir(), "sweeptips-"));
  const g = (args) => execFileSync("git", ["-C", root, ...args], { stdio: "pipe" }).toString().trim();
  g(["init", "-q", "-b", "main"]);
  g(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"]);
  g(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "second"]);
  return { root, tip: g(["rev-parse", "HEAD"]) };
}

const bugBody = (tips) => tips.map((t) => `<!-- ${MERGE_BLOCKED_TAG} tip=${t} -->`).join("\n");

function harness(bug, root) {
  const calls = [];
  const errOut = new Sink();
  const gh = async (args) => {
    calls.push(args);
    return args[1] === "list" ? JSON.stringify([bug]) : "";
  };
  const run = () => sweepMergeBlockedBugs({ gh, root, errOut });
  return { calls, errOut, run };
}

const callsFor = (calls, sub) => calls.filter((c) => c[1] === sub);

test("the tip scan skips a recorded tip that never landed and closes on the first one that did", async () => {
  const { root, tip } = repoWithTwoCommits();
  const shortTip = tip.slice(0, 7);
  const bug = { number: 9, labels: [{ name: "ready-for-agent" }], body: bugBody([FOREIGN_TIP, tip]) };
  const h = harness(bug, root);
  const closed = await h.run();
  assert.deepEqual(closed, [9]);
  const closes = callsFor(h.calls, "close");
  assert.equal(closes.length, 1, "one recorded strand closes the bug once");
  assert.equal(closes[0][2], "9");
  assert.match(closes[0][4], new RegExp(`recorded stranded tip ${shortTip} is now an ancestor`));
  assert.ok(!closes[0][4].includes(FOREIGN_TIP.slice(0, 7)), "the comment names the landed tip, never the foreign one");
  assert.match(h.errOut.text, /bug #9 closed/);
});

test("a bug whose every recorded tip is foreign stays open and escalates", async () => {
  const { root } = repoWithTwoCommits();
  const bug = { number: 11, labels: [{ name: "ready-for-agent" }], body: `${bugBody([FOREIGN_TIP])}\n- repair attempts failed: 2` };
  const h = harness(bug, root);
  const closed = await h.run();
  assert.deepEqual(closed, []);
  assert.equal(callsFor(h.calls, "close").length, 0);
  assert.equal(callsFor(h.calls, "edit").length, 1);
  assert.match(h.errOut.text, /ready-for-human/);
});
