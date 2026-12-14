/**
 * the candidate's budget: three whole-tree executions, the explicit no-candidate skip, main-moved rebases in a throwaway worktree, pre-existing failures left to their owners
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CANDIDATE_BUDGET_CAP, defaultProbeGate, BRANCH, fixture,
  fakeGh, runQ, PROBE_GREEN_OUTPUT, PROBE_RED_OUTPUT,
  candidateRecordOf, candidateArtifactOf, candidateLines, onceRedShapeGate,
  censusHostGate, routedCensusSandbox,
} from "./afkqueue-helpers.mjs";

describe("#604 the budget bounds the night at three whole-tree executions: two unknown container attempts still leave the host run", () => {
  let h, gh, prompts, branches, ran;
  before(async () => {
    h = fixture();
    h.commitStaging("#7: stranded work");
    gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    prompts = [];
    branches = [];
    ran = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: async (opts) => {
        branches.push(opts.branch);
        if (opts.branch.startsWith("afk/probe-")) return routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT)(opts);
        throw new Error("docker: the exec died");
      },
      run: async (args) => { prompts.push(args.prompt); return { iterations: [{ sessionId: "s1" }] }; },
    });
  });
  after(() => h?.cleanup());

  it("lets the host's authority stand through an unknown container", () => {
    assert.equal(ran.r.exitCode, 0, "an unknown container does not stop the night — the host's authority stands");
    assert.match(ran.err, /could not produce a verdict \(unknown: the candidate sandbox could not start: docker: the exec died\) — retrying once/);
    assert.match(ran.err, /^==> AFK candidate: [0-9a-f]{7} · container unknown · host green · \d+s\+\d+s · diagnostic\n    container unverified$/m);
  });

  it("retries the unknown container exactly once", () => {
    assert.equal(branches.filter((b) => b.startsWith("afk/candidate-")).length, 2, "the unknown container retried exactly once");
  });

  it("spends the whole night's budget and records the unknown verdict", () => {
    const rec = candidateRecordOf(h);
    assert.deepEqual(rec.verdicts, { container: "unknown", host: "green" });
    assert.equal(rec.container.attempts.length, 2);
    assert.equal(rec.budget.used, CANDIDATE_BUDGET_CAP, "two container attempts + the host run = the whole night's budget");
    assert.equal(rec.budget.cap, 3);
    assert.deepEqual(rec.budget.skipped, []);
  });

  it("names the container unverified and still lands the strand", () => {
    assert.match(candidateArtifactOf(h), /container unverified — the container run produced no verdict/);
    assert.equal(prompts.length, 1, "the absorb session still runs — the repair owns the strand");
    assert.ok(gh.closes.some((c) => c.number === 7), "the strand still lands on the host's authority");
  });
});

test("#604 no candidate: the phase skips with a named why, the record says so, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const prompts = [];
    const { r, err } = await runQ(h, {
      gh,
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT),
      run: async (args) => { prompts.push(args.prompt); return { iterations: [{ sessionId: "s1" }] }; },
    });
    assert.equal(r.exitCode, 0);
    assert.equal(candidateLines(err).length, 0, "a skipped candidate prints no candidate line");
    assert.match(err, /AFK queue: no landing candidate — afk\/staging does not exist; the launch phases already judged the tree the sessions share\./);
    const rec = candidateRecordOf(h);
    assert.equal(rec.skipped.why, "afk/staging does not exist");
    assert.equal(rec.candidate, null);
    assert.equal(rec.mode, "diagnostic");
    assert.ok(rec.baseline && rec.probe, "the skip record still points at the launch phases' records");
    assert.match(candidateArtifactOf(h), /no candidate ran — afk\/staging does not exist/);
    assert.equal(prompts.length, 1, "the ticket session ran");
  } finally { h.cleanup(); }
});

test("#604 main moved: the candidate is staging rebased onto main's frozen tip in a throwaway worktree — the branch never moves", async () => {
  const h = fixture();
  try {
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    const stagingTip = h.commitStaging("#7: stranded work");
    const stagingTree = h.rev(`${stagingTip}^{tree}`);
    const mainTip = h.commitMain("#9: main moved on");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    const sandboxes = [];
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: async (opts) => {
        sandboxes.push({ branch: opts.branch, baseBranch: opts.baseBranch });
        return routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT)(opts);
      },
      run: async () => ({ iterations: [{ sessionId: "s1" }] }),
    });
    assert.equal(r.exitCode, 0);
    const branchAfter = h.rev(BRANCH);
    assert.ok(branchAfter === null || branchAfter === stagingTip, "the candidate rebase never moves afk/staging (the boundary's own landing deletes it after the merge)");
    assert.match(err, /^==> AFK candidate: /m);
    const rec = candidateRecordOf(h);
    assert.equal(rec.candidate.rebased, true);
    assert.equal(rec.candidate.stagingTip, stagingTip);
    assert.equal(rec.candidate.mainTip, mainTip);
    assert.notEqual(rec.candidate.tree, stagingTree, "the candidate tree is the rebased tree, not the staging tip's");
    assert.equal(h.rev(`${rec.candidate.sha}^`), mainTip, "the candidate sits directly on main's frozen tip");
    const candidateCall = sandboxes.find((s) => s.branch.startsWith("afk/candidate-"));
    assert.equal(candidateCall.baseBranch, rec.candidate.sha, "the candidate container runs the rebased tree");
    assert.match(candidateArtifactOf(h), /rebased onto main's tip/);
  } finally { h.cleanup(); }
});

describe("#604 a failure the launch phases already own is pre-existing: the candidate records it and the night proceeds", () => {
  let h, prompts, ran;
  before(async () => {
    h = fixture();
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    h.commitStaging("#7: stranded work");
    writeFileSync(join(h.dir, "probe-waivers.json"), `${JSON.stringify({ waivers: [{ step: "suite", reason: "the container cannot run the suite yet", ticket: 999, expiry: "2999-12-31" }] }, null, 2)}\n`);
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    prompts = [];
    ran = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      baselineGate: { argv: ["sh", "-c", "printf '== suite\\n   PASS suite\\n'"], timeoutSecs: 5, targetSecs: 300 },
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_RED_OUTPUT, PROBE_RED_OUTPUT),
      run: async (args) => { prompts.push(args.prompt); return { iterations: [{ sessionId: "s1" }] }; },
    });
  });
  after(() => h?.cleanup());

  it("leaves the failure to its owners and proceeds", () => {
    assert.equal(ran.r.exitCode, 0, "a pre-existing failure is never addressed by the candidate loop");
    assert.equal(prompts.length, 1);
  });

  it("records the consumed waiver and the container-only bucket", () => {
    const rec = candidateRecordOf(h);
    assert.equal(rec.verdicts.container, "green-modulo-waivers", "the same waiver the launch probe consumed covers the candidate's run");
    assert.deepEqual(rec.waivers.consumed.map((w) => w.step), ["suite"]);
    assert.equal(rec.waivers.available, 1);
    assert.deepEqual(rec.waivers.consumed.map((w) => w.step), ["suite"]);
    assert.deepEqual(rec.preExisting, [{ step: "suite", bucket: "container-only" }]);
    assert.deepEqual(rec.failing, []);
  });

  it("does not let the waived failure pre-empt the host run", () => {
    const rec = candidateRecordOf(h);
    assert.equal(rec.budget.used, 2, "the waived container failure does not pre-empt the host run");
    assert.deepEqual(rec.verdicts, { container: "green-modulo-waivers", host: "green" });
    assert.equal(rec.host.census.suite.outcome, "pass");
  });

  it("names the pre-existing failures in the artifact", () => {
    assert.match(candidateArtifactOf(h), /pre-existing failures \(already failed in the launch baseline\/probe — the launch's waivers own them; not addressed here\)/);
    assert.match(candidateArtifactOf(h), /`suite` \(container-only\)/);
  });
});
