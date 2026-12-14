/**
 * the candidate's two gates: container first, then the boundary's whole-tree gate, one candidate line naming both verdicts, the record carrying tree, durations and attempts
 */
import { describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CANDIDATE_BUDGET_CAP, defaultProbeGate, fixture, fakeGh,
  runQ, PROBE_GREEN_OUTPUT, candidateRecordOf, candidateArtifactOf,
  candidateLines, onceRedShapeGate, censusHostGate, routedCensusSandbox,
} from "./afkqueue-helpers.mjs";

describe("#604 the landing candidate runs container-first, then the boundary's own whole-tree gate", () => {
  let h, err, r, sandboxes, suiteExecutions, stagingTip, mainTip;
  before(async () => {
    h = fixture();
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    stagingTip = h.commitStaging("#7: stranded work");
    mainTip = h.rev("main");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    sandboxes = [];
    suiteExecutions = [];
    const ran = await runQ(h, {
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
    r = ran.r;
    err = ran.err;
    suiteExecutions.push(...readFileSync(join(h.dir, ".sandcastle", "logs", "suite-count"), "utf8").trim().split("\n"));
  });
  after(() => h?.cleanup());

  it("lets a green candidate proceed", () => {
    assert.equal(r.exitCode, 0, "a green candidate lets the night proceed");
  });

  it("names both verdicts on exactly one candidate line", () => {
    assert.equal(candidateLines(err).length, 1, "exactly one candidate line");
    assert.match(err, /^==> AFK candidate: [0-9a-f]{7} · container green · host green · \d+s\+\d+s · diagnostic$/m);
  });

  it("runs one candidate container from the candidate sha", () => {
    const candidateCalls = sandboxes.filter((s) => s.branch.startsWith("afk/candidate-"));
    assert.equal(candidateCalls.length, 1, "one candidate container");
    assert.equal(candidateCalls[0].baseBranch, stagingTip, "the candidate container starts from the candidate sha");
    assert.equal(sandboxes.filter((s) => s.branch.startsWith("afk/probe-")).length, 1);
  });

  it("reuses the candidate's recorded pass instead of re-running the gate", () => {
    assert.equal(suiteExecutions.length, 1, `the landing reuses the candidate's recorded pass instead of re-running the whole-tree gate (got ${suiteExecutions.length})`);
    const stagingTree = h.rev(`${stagingTip}^{tree}`);
    const pass = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.equal(pass.tip, stagingTip);
    assert.equal(pass.head, mainTip);
    assert.equal(pass.tree, stagingTree, "the recorded pass names the exact tree it tested");
    assert.match(pass.testedAt, /T/);
  });
});

describe("#604 the candidate record names the tree, both verdicts and both durations", () => {
  let rec, stagingTip, mainTip, stagingTree;
  before(async () => {
    const h = fixture();
    try {
      mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
      stagingTip = h.commitStaging("#7: stranded work");
      stagingTree = h.rev(`${stagingTip}^{tree}`);
      mainTip = h.rev("main");
      const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
      await runQ(h, {
        gh,
        shapeGate: onceRedShapeGate,
        suiteGate: censusHostGate(h),
        probeGate: defaultProbeGate({}),
        probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT),
        run: async () => ({ iterations: [{ sessionId: "s1" }] }),
      });
      rec = candidateRecordOf(h);
    } finally { h.cleanup(); }
  });

  it("predicts the mode and names the tree it tested", () => {
    assert.equal(rec.mode, "diagnostic", "the candidate run predicts, never authorizes");
    assert.equal(rec.candidate.sha, stagingTip);
    assert.equal(rec.candidate.tree, stagingTree);
    assert.equal(rec.candidate.stagingTip, stagingTip);
    assert.equal(rec.candidate.mainTip, mainTip);
    assert.equal(rec.candidate.rebased, false);
  });

  it("carries both verdicts and both durations", () => {
    assert.deepEqual(rec.verdicts, { container: "green", host: "green" });
    assert.ok(Number.isFinite(rec.durations.containerSecs) && rec.durations.containerSecs >= 0, "the record carries the container run's duration");
    assert.ok(Number.isFinite(rec.durations.hostSecs) && rec.durations.hostSecs >= 0, "the record carries the host run's duration");
  });

  it("spends the budget it names", () => {
    assert.equal(rec.budget.used, 2, "one container execution + one host execution");
    assert.equal(rec.budget.cap, CANDIDATE_BUDGET_CAP);
  });
});

describe("#604 the candidate record carries the attempts and the artifact names the phases; the strand lands at the absorb session", () => {
  let h, rec, artifact, prompts, gh;
  before(async () => {
    h = fixture();
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    h.commitStaging("#7: stranded work");
    gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    prompts = [];
    await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT),
      run: async (args) => { prompts.push(args.prompt); return { iterations: [{ sessionId: "s1" }] }; },
    });
    rec = candidateRecordOf(h);
    artifact = candidateArtifactOf(h);
  });
  after(() => h?.cleanup());

  it("records clean phases with one container attempt", () => {
    assert.deepEqual(rec.failing, []);
    assert.deepEqual(rec.preExisting, []);
    assert.equal(rec.container.attempts.length, 1);
    assert.match(rec.container.attempts[0].log, /candidate/);
    assert.equal(rec.host.reused, false);
    assert.equal(rec.host.census.suite.outcome, "pass");
  });

  it("names the phases in the artifact", () => {
    assert.match(artifact, /mode: `diagnostic` — the candidate run predicts, never authorizes/);
    assert.match(artifact, /candidate tree: `[0-9a-f]{40}` — the afk\/staging tip verbatim \(main has not moved: merge base [0-9a-f]+ is main's tip\)/);
    assert.match(artifact, /container run \(system-full @container-linux\): `green` in \d+s — 1 attempt/);
    assert.match(artifact, /host run \(system-full @host-macos\): `green` — fresh run of the boundary's own whole-tree executor in \d+s/);
    assert.match(artifact, /whole-tree executions: 2 of 3 budgeted for the night/);
    assert.match(artifact, /launch baseline: `green@host-macos`/);
    assert.match(artifact, /launch probe: `green@container-linux`/);
    assert.match(artifact, /repair pending at run time: yes/);
  });

  it("shows both sides passing in the dependency and suite rows", () => {
    assert.match(artifact, /\| deps \| pass \| pass \| pass-both \|/);
    assert.match(artifact, /\| suite \| pass \| pass \| pass-both \|/);
  });

  it("lands the strand at the absorb session", () => {
    assert.equal(prompts.length, 1, "the absorb session runs after the green candidate");
    assert.ok(gh.closes.some((c) => c.number === 7), "the strand lands at the absorb session's boundary and the ticket closes");
  });
});
