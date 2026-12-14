/**
 * the boundary floor: the P4 arithmetic, the ticket refused past (deadline − floor), the night report's phases, deepGateRequired's threshold and the budget's exceptions
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  boundaryFloorSecs, deepGateRequired, writeDeepRequired, BRANCH,
  fixture, fakeGh, fakeRun, runQ,
} from "./afkqueue-helpers.mjs";

test("#607 the boundary floor's P4 term is two whole-tree runs — the arithmetic, not a number", () => {
  const f = boundaryFloorSecs({ wholeTreeSecs: 300, shapeSecs: 120, deepSecs: 0 });
  assert.equal(f.p4Secs, 2 * 300, "P4's worst case is exactly two whole-tree runs: a rebase attempt that loses the race, then the reconcile fallback");
  assert.equal(f.p3Secs, 120 + 1 * 300, "P3's worst case is the shape gate plus one whole-tree run");
  assert.equal(f.secs, f.p3Secs + f.p4Secs);
  assert.match(f.arithmetic, /P3 420s \(shape gate 120s \+ whole-tree gate 1×300s \+ deep gate 0s\)/);
  assert.match(f.arithmetic, /P4 600s \(2 whole-tree runs × 300s — a rebase attempt that loses the race, then the reconcile fallback\)/);
  const withDeep = boundaryFloorSecs({ wholeTreeSecs: 300, shapeSecs: 120, deepSecs: 1800 });
  assert.equal(withDeep.p3Secs, 120 + 300 + 1800, "the deep gate's bound joins P3's worst case when the threshold says it is remaining");
  assert.equal(withDeep.p4Secs, 600, "the deep term never changes P4 — P4 is whole-tree runs only");
});

describe("#607 the floor: a ticket that cannot finish before (deadline − floor) is not started, and the night report carries the floor's arithmetic", () => {
  let h, prompts, report, out, ran;
  before(async () => {
    h = fixture();
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    prompts = [];
    const now = () => 0;
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    const outcome = await runQ(h, {
      gh,
      run,
      maxMinutes: 1,
      now,
      shapeGate: { argv: ["true"], timeoutSecs: 90 },
    });
    ran = outcome;
    out = outcome.out;
    report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
  });
  after(() => h?.cleanup());

  it("stops naturally without starting a ticket session", () => {
    assert.equal(ran.r.exitCode, 0, "the floor stop is a natural end, not a refusal");
    assert.equal(prompts.length, 0, "no ticket session starts once the floor cannot fit the remaining budget");
    assert.match(out, /stop: the boundary floor reserves 90s of the AFK_MAX_MINUTES budget \(1 min — 60s left\): no further ticket session starts/);
    assert.doesNotMatch(out, /stranded/);
    assert.match(ran.err, /^AFK queue: the landing-candidate phase is skipped — the boundary floor \(90s\) reserves the remaining 60s/m);
  });

  it("names the deadline and the floor's arithmetic", () => {
    assert.match(report, /^# AFK night report$/m);
    assert.match(report, /^deadline: 1 min \(AFK_MAX_MINUTES\)$/m);
    assert.match(report, /^floor: 90s = P3 90s \(shape gate 90s \+ whole-tree gate 1×0s \+ deep gate 0s\) \+ P4 0s \(2 whole-tree runs × 0s — a rebase attempt that loses the race, then the reconcile fallback\)$/m, "the report shows the floor's value and its arithmetic");
    assert.match(report, /^whole-tree measurement: the host baseline's system-full run — the worst host whole-tree run this invocation$/m, "the whole-tree term is measured this invocation, never a pinned number");
  });

  it("reports each phase and the empty landing", () => {
    assert.match(report, /^- P0 host baseline: green in 0s$/m);
    assert.match(report, /^- P1 container probe: green in \d+s$/m);
    assert.match(report, /^- landing candidate \(diagnostic\): skipped — the boundary floor \(90s\) reserves the remaining 60s — the candidate is diagnostic and never eats the boundary's reserve$/m);
    assert.match(report, /^- P2 sessions: 0 ticket sessions started · further tickets not started — the boundary floor \(90s\) holds the rest of the budget$/m);
    assert.match(report, /^- P3\/P4 boundary: no landing$/m);
    assert.match(report, /^## Tickets landed$/m);
    assert.match(report, /^none$/m);
  });
});

describe("#607 a night that hits the deadline still lands what it validated", () => {
  let h, gh, prompts, report, out, ran;
  before(async () => {
    h = fixture();
    gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    prompts = [];
    let clock = 1_000_000;
    const run = fakeRun(h, [
      (p) => {
        clock += 61_000;
        h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`);
      },
    ], prompts);
    const outcome = await runQ(h, { gh, run, maxMinutes: 1, now: () => clock });
    ran = outcome.r;
    out = outcome.out;
    report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
  });
  after(() => h?.cleanup());

  it("lands the validated ticket and stops on the budget", () => {
    assert.equal(ran.exitCode, 0);
    assert.equal(prompts.length, 1);
    assert.deepEqual(gh.closes.map((c) => c.number), [260]);
    assert.match(out, /landed 1 · skipped 0 · absorbed 0 · failed 0 · 1 ticket session · tickets not started — the AFK_MAX_MINUTES budget expired · stop: AFK_MAX_MINUTES budget reached \(1 min this invocation\)/, "the summary says which phases ran and which were skipped");
  });

  it("carries the floor's shape and each phase in the report", () => {
    assert.match(report, /^floor: \d+s = P3 \d+s \(shape gate 5s \+ whole-tree gate 1×\d+s \+ deep gate 0s\) \+ P4 \d+s \(2 whole-tree runs × \d+s — a rebase attempt that loses the race, then the reconcile fallback\)$/m);
    assert.match(report, /^- P0 host baseline: green in \d+s$/m);
    assert.match(report, /^- P1 container probe: green in \d+s$/m);
    assert.match(report, /^- landing candidate \(diagnostic\): skipped — afk\/staging does not exist$/m);
    assert.match(report, /^- P2 sessions: 1 ticket session started · further tickets not started — the AFK_MAX_MINUTES budget expired$/m);
    assert.match(report, /^- P3\/P4 boundary: 1 landing \(ff\)$/m);
  });

  it("names the landed ticket with its landing sha", () => {
    const sha = h.git(["rev-parse", "--short=7", "HEAD"]);
    assert.match(report, new RegExp(`^- #260 \`${sha}\` #260: work$`, "m"), "a landed ticket is named with its landing sha");
  });

  it("carries the differential, waivers and stop line", () => {
    assert.match(report, /^## Differential — host@host-macos vs container@container-linux, per step$/m);
    assert.match(report, /^\| step \| host \| container \| reading \|$/m);
    assert.match(report, /^\| suite \| not-run \| pass \| pass-both \|$/m);
    assert.match(report, /^## Waivers applied$/m);
    assert.match(report, /^none$/m);
    assert.match(report, /^stop: AFK_MAX_MINUTES budget reached \(1 min this invocation\)$/m);
  });
});

test("#607 deepGateRequired: the threshold counts landed tickets, pending staging subjects and the session about to run", async () => {
  const h = fixture();
  try {
    const gate = { argv: ["true"], minTickets: 3, timeoutSecs: 5 };
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set() }), false, "nothing landed and nothing pending — the next session cannot cross the threshold");
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set([260, 261]), extraTickets: 1 }), true, "two landed plus the session about to run reaches the threshold");
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set([260, 261]), extraTickets: 0 }), false, "without the +1 the pending session does not count");
    h.commitStaging("#270: pending work");
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set([260]), extraTickets: 1 }), true, "a pending staging subject counts toward the threshold");
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set() }), false, "one pending subject alone stays under the threshold");
    writeDeepRequired(h.dir, { required: "test" });
    assert.equal(deepGateRequired({ root: h.dir, branch: BRANCH, gate, landedTickets: new Set() }), true, "an existing deepRequired marker forces the deep test regardless of the count");
  } finally {
    h.cleanup();
  }
});

test("#418 budget: the drained-queue repair session does not consume the ticket budget", async () => {
  const h = fixture();
  try {
    const orphan = "ee".repeat(20);
    const gh = fakeGh({
      issues: [
        { number: 260, title: "a" },
        { number: 500, title: "AFK cannot merge afk/staging to main — suite", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrepair attempts failed: 0`, labels: ["ready-for-agent"] },
      ],
      blocked: { 500: 1 },
    });
    const prompts = [];
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`), () => h.commitStaging("repair: make the staging branch landable")], prompts);
    const { r, out, err } = await runQ(h, { gh, run, maxTickets: 2 });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "two landings: the one ticket session and the budget-free repair session");
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /repair session/);
    assert.match(err, /running ONE repair session/);
    assert.match(out, /stop: no unblocked, untried ticket/);
  } finally {
    h.cleanup();
  }
});
