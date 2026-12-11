import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepMergeBlockedBugs } from "../../src/afkq/afkq-sweep.mjs";
import { MERGE_BLOCKED_TAG } from "../../src/afkbugbody.mjs";

const UNLANDED_TIP = "a".repeat(40);

function repo() {
  const root = mkdtempSync(join(tmpdir(), "sweepgherr-"));
  const g = (...a) => execFileSync("git", ["-C", root, ...a], { stdio: "pipe" }).toString().trim();
  g("init", "-q", "-b", "main");
  g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
  return { root, tip: g("rev-parse", "HEAD") };
}

function bugFor(tip, failures) {
  return {
    number: 7,
    labels: [{ name: "ready-for-agent" }],
    body: `<!-- ${MERGE_BLOCKED_TAG} tip=${tip} -->\n- repair attempts failed: ${failures}`,
  };
}

function harness({ bug, closeImpl = async () => "", editImpl = async () => "", commentImpl = async () => "" }) {
  const calls = [];
  const gh = async (args) => {
    calls.push(args);
    if (args[1] === "list") return JSON.stringify([bug]);
    if (args[1] === "close") return closeImpl(args);
    if (args[1] === "edit") return editImpl(args);
    if (args[1] === "comment") return commentImpl(args);
    return "";
  };
  const errLog = [];
  return { calls, gh, errOut: { write: (s) => errLog.push(s) }, errLog };
}

const callsFor = (calls, sub) => calls.filter((c) => c[1] === sub);

test("gh error on close: a landed strand's bug is left open, never escalated", async () => {
  const { root, tip } = repo();
  const bug = bugFor(tip, 2);
  const h = harness({ bug, closeImpl: async () => { throw new Error("transient gh failure"); } });
  const closed = await sweepMergeBlockedBugs({ gh: h.gh, root, errOut: h.errOut });
  assert.deepEqual(closed, []);
  assert.equal(callsFor(h.calls, "close").length, 1);
  assert.equal(callsFor(h.calls, "edit").length, 0);
  assert.equal(callsFor(h.calls, "comment").length, 0);
  assert.match(h.errLog.join("\n"), /retries at the next startup/);
});

test("genuine not-landed strand with 2 failed repairs still escalates", async () => {
  const { root } = repo();
  const bug = bugFor(UNLANDED_TIP, 2);
  const h = harness({ bug });
  const closed = await sweepMergeBlockedBugs({ gh: h.gh, root, errOut: h.errOut });
  assert.deepEqual(closed, []);
  assert.equal(callsFor(h.calls, "close").length, 0);
  assert.equal(callsFor(h.calls, "edit").length, 1);
  assert.ok(callsFor(h.calls, "edit")[0].includes("--add-label"));
  assert.ok(callsFor(h.calls, "edit")[0].includes("ready-for-human"));
  assert.equal(callsFor(h.calls, "comment").length, 1);
});

test("the relabel fails first: no runbook is posted and the next sweep tries again", async () => {
  const { root } = repo();
  const bug = bugFor(UNLANDED_TIP, 2);
  const h = harness({ bug, editImpl: async () => { throw new Error("transient gh failure"); } });
  await sweepMergeBlockedBugs({ gh: h.gh, root, errOut: h.errOut });
  await sweepMergeBlockedBugs({ gh: h.gh, root, errOut: h.errOut });
  assert.equal(callsFor(h.calls, "edit").length, 2, "a relabel that never landed leaves the bug ready-for-agent, so the retry the log promises is real");
  assert.equal(callsFor(h.calls, "comment").length, 0);
  assert.match(h.errLog.join("\n"), /failed at the relabel .*no runbook is posted.* retries at the next sweep/);
});

test("the relabel lands and the comment fails: the guard holds and nothing re-posts", async () => {
  const { root } = repo();
  const bug = bugFor(UNLANDED_TIP, 2);
  const h = harness({
    bug,
    editImpl: async () => {
      bug.labels = [{ name: "ready-for-human" }];
      return "";
    },
    commentImpl: async () => { throw new Error("transient gh failure"); },
  });
  await sweepMergeBlockedBugs({ gh: h.gh, root, errOut: h.errOut });
  await sweepMergeBlockedBugs({ gh: h.gh, root, errOut: h.errOut });
  assert.equal(callsFor(h.calls, "edit").length, 1, "the landed relabel is the once-per-bug guard: the next sweep leaves it alone");
  assert.equal(callsFor(h.calls, "comment").length, 1, "the runbook is not re-posted at the next sweep");
  const log = h.errLog.join("\n");
  assert.match(log, /relabeled ready-for-human but the runbook comment failed .* nothing re-posts/);
  assert.doesNotMatch(log, /retries at the next sweep/);
});

test("successful close still closes a landed strand's bug, without touching the drained path", async () => {
  const { root, tip } = repo();
  const bug = { ...bugFor(tip, 2), body: `${bugFor(tip, 2).body}\nrefs: #3` };
  const h = harness({ bug });
  const closed = await sweepMergeBlockedBugs({ gh: h.gh, root, errOut: h.errOut });
  assert.deepEqual(closed, [7]);
  assert.equal(callsFor(h.calls, "close").length, 1);
  assert.equal(callsFor(h.calls, "view").length, 0);
  assert.equal(callsFor(h.calls, "edit").length, 0);
  assert.equal(callsFor(h.calls, "comment").length, 0);
  assert.match(h.errLog.join("\n"), /closed/);
});
