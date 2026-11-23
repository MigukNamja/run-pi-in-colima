/**
 * #888: a repair session buys its task from the refusal itself — the repair text and output reach the prompt, a blind refusal buys no session, a ticket attempt's note never rides along
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { applySyncOutcome } from "../../src/afkoutcome.mjs";
import { boundedRefusalText, buildRepairPrompt, hasRepairText, refusalCarry } from "../../src/afkq/afkq-prompt.mjs";
import { composePrompt } from "../../src/afkq/afkq-outcomes.mjs";
import { refusedResult } from "../../src/afksync/afksync-landing.mjs";
import { mergeBlockedLabel } from "../../src/afksync.mjs";

const REPAIR = "the changed-line coverage gate refuses: 1 added candidate line never executed: scripts/test-parallel.mjs:48. The repair is a test that executes the named lines.";
const refusal = { kind: "coverage", detail: "diffcov verdict: refuse (coverage)", repair: REPAIR, output: "diffcov: refuse (coverage)" };
const BUYING = ["suite", "deep", "shape", "hook", "container", "coverage", "freeids"];

function freshState() {
  return { repairFailures: 0, repairSessions: 0, repairPending: false, pendingAbsorb: false, consecutiveFailures: 0, consecutiveRefusals: 0, retryAttempts: 0, lastRefusal: null, strand: null };
}

async function refuse(kind, extra) {
  const state = freshState();
  const lines = [];
  const next = await applySyncOutcome({
    sync: { outcome: "refused", kind, detail: `${kind} detail`, ...extra },
    mode: "ticket",
    state,
    summary: { failed: 0 },
    errOut: { write: (l) => lines.push(l) },
    turn: { errOut: { write() {} }, ghFn: null, root: "/nonexistent", night: { parkedTonight: [] } },
  });
  return { state, lines, next };
}

test("#888 a coverage refusal's repair text, detail and output are the repair prompt's task, not the merge-main recipe", () => {
  const p = buildRepairPrompt({ refusalKind: "coverage", refusal, recentCommits: [{ short: "abc1234", subject: "#844: glob" }] });
  assert.match(p, /AFK repair session/);
  assert.ok(p.includes(REPAIR));
  assert.match(p, /scripts\/test-parallel\.mjs:48/);
  assert.match(p, /diffcov verdict: refuse \(coverage\)/);
  assert.match(p, /diffcov: refuse \(coverage\)/);
  assert.match(p, /already a fast-forward of the host branch/);
  assert.match(p, /- abc1234 #844: glob/);
  assert.match(p, /at most 2 repair attempts/);
  assert.doesNotMatch(p, /git merge main/);
});

test("#888 a refusal with no output omits the captured-output block", () => {
  const { output, ...bare } = refusal;
  assert.doesNotMatch(buildRepairPrompt({ refusal: bare }), /Captured output/);
});

test("#888 a repair prompt for a tracked bug or a refusal with no text keeps the absorb recipe", () => {
  assert.match(buildRepairPrompt({ bugNumber: 420, refusal }), /repairs merge-blocked bug #420/);
  assert.match(buildRepairPrompt({ refusalKind: "suite", refusal: { kind: "suite", detail: "d" } }), /`git merge main`/);
});

test("#888 composePrompt in repair mode inlines the refusal and drops the ticket attempt's rejection", () => {
  const lastRejection = { ticket: 844, attempt: 1, attempts: 3, at: "t", message: "unreviewed [not-called]", tool: null };
  const p = composePrompt({ mode: "repair", repairBugNumber: null, lastRefusal: refusal, lastRejection, recent: [], template: "T" });
  assert.ok(p.includes(REPAIR));
  assert.doesNotMatch(p, /previous attempt/);
  assert.doesNotMatch(p, /not-called/);
});

test("#888 refusal text is stripped of control codes and bounded before it reaches state or prompt", () => {
  const raw = `\u001b[31mred\u001b[0m\r\n${"x".repeat(5000)}`;
  const out = boundedRefusalText(raw, { max: 100 });
  assert.equal(out.length, 100);
  assert.doesNotMatch(out, /[\u001b\r]/);
  const many = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
  assert.equal(boundedRefusalText(many, { max: 4000, lines: 40 }).split("\n").length, 40);
  assert.deepEqual(refusalCarry({}), {});
  assert.deepEqual(refusalCarry({ repair: " fix it ", mergeErr: "tail" }), { repair: "fix it", output: "tail" });
  assert.equal(hasRepairText({ kind: "suite" }), false);
  assert.equal(hasRepairText(null), false);
});

test("#888 every refusal kind that buys a repair session carries its repair text into the prompt; one without text buys none", async () => {
  for (const kind of BUYING) {
    assert.equal(mergeBlockedLabel(kind), "ready-for-agent", kind);
    const bought = await refuse(kind, { repair: `repair ${kind}`, mergeErr: "out" });
    assert.equal(bought.state.repairPending, true, kind);
    assert.equal(bought.state.repairSessions, 1, kind);
    assert.equal(bought.state.lastRefusal.repair, `repair ${kind}`);
    const prompt = composePrompt({ mode: "repair", lastRefusal: bought.state.lastRefusal, recent: [], template: "T" });
    assert.ok(prompt.includes(`repair ${kind}`), kind);
    const blind = await refuse(kind, {});
    assert.equal(blind.state.repairPending, false, kind);
    assert.equal(blind.state.repairSessions, 0, kind);
    assert.match(blind.lines.join(""), /no repair text — a repair session would run blind/);
  }
});

test("#888 a refused landing carries the gate's repair text and output; a bare refusal stays bare", () => {
  const carried = refusedResult("coverage", 2, "d", { repair: "write the test", mergeErr: "tail", kind: "x" });
  assert.equal(carried.repair, "write the test");
  assert.equal(carried.mergeErr, "tail");
  assert.deepEqual(refusedResult("suite", 1, "d"), { outcome: "refused", kind: "suite", deleted: false, commits: 1, detail: "d" });
});
