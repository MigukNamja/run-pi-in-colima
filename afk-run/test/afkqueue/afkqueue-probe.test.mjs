/**
 * the container probe: one line and one artifact with both verdicts after the baseline; a container-only failure is red and files the probe-red repair
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import {
  defaultProbeGate, fixture, fakeGh, fakeRun,
  runQ, redGate, PROBE_RED_OUTPUT, greenProbeSandbox,
  probeRecordOf, probeArtifactOf, probeLines,
} from "./afkqueue-helpers.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probePhase } from "../../src/afkq/afkq-phases-baseline.mjs";

describe("#602 the container probe runs after the green baseline and before the first pick: one line, one artifact with both verdicts and both durations, and the night proceeds", () => {
  let h, prompts, probeOpts, commands, ran, rec, artifact;
  before(async () => {
    h = fixture();
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    prompts = [];
    probeOpts = [];
    commands = [];
    const probeSandbox = async (opts) => {
      probeOpts.push(opts);
      return greenProbeSandbox(commands)();
    };
    const outcome = await runQ(h, {
      gh,
      probeGate: defaultProbeGate({}),
      run: async (args) => {
        prompts.push(args.prompt);
        return { iterations: [{ sessionId: "s1" }] };
      },
      probeSandbox,
    });
    ran = outcome;
    rec = probeRecordOf(h);
    artifact = probeArtifactOf(h);
  });
  after(() => h?.cleanup());

  it("proceeds after the green probe", () => {
    assert.equal(ran.r.exitCode, 0, "a green probe does not stop the night");
    assert.equal(prompts.length, 1, "the ticket session ran after the green probe");
    assert.equal(ran.r.stopReason, "no unblocked, untried ticket");
  });

  it("prints one baseline line and one probe line, and runs the whole-tree executor in the container", () => {
    const phaseLines = ran.err.match(/^==> AFK (baseline|probe): .*$/gm) ?? [];
    assert.equal(phaseLines.length, 2, "a launch prints exactly one baseline line and exactly one probe line");
    assert.match(ran.err, /^==> AFK probe: [0-9a-f]{12} · green · \d+s$/m);
    assert.deepEqual(commands, ["CI=true npm run verify -- --all --strict 2>&1"], "the default probe gate is the whole-tree gate's executor form inside the container");
  });

  it("records the green verdict against the baseline and a pass-both differential", () => {
    assert.equal(rec.verdict, "green");
    assert.equal(rec.sha, h.rev("main"), "the record pins the tip the probe judged");
    assert.deepEqual(rec.differential.map((d) => d.bucket), Array(7).fill("pass-both"), "a green container over a green host is pass-both on every step the container ran");
    assert.ok(rec.baseline, "the probe record points at the P0 baseline record it diffed against");
    assert.equal(rec.baseline.verdict, "green");
    assert.ok(Number.isFinite(rec.baseline.durationSecs));
    assert.deepEqual(rec.waivers.consumed, [], "a green probe consumes no waiver");
    assert.deepEqual(rec.waivers.refusals, [], "an absent waiver file is waiver-free, not a refusal");
    assert.deepEqual(rec.failing, []);
  });

  it("works a throwaway branch with the ticket session's hooks", () => {
    assert.ok(probeOpts[0].branch.startsWith("afk/probe-"), "the probe works a throwaway branch, never main");
    assert.equal(probeOpts[0].baseBranch, h.rev("main"), "the probe container starts from the tip the baseline judged");
    assert.ok(probeOpts[0].hooks, "the probe's sandbox runs the same setup hooks as a ticket session");
  });

  it("carries both durations and the differential in the artifact", () => {
    assert.match(artifact, /verdict: `green@container-linux`/);
    assert.match(artifact, /host baseline: `green@host-macos` in \d+s/);
    assert.match(artifact, /container probe: \d+s \(bound \d+s, 1 attempt\)/, "the one artifact carries both durations");
    assert.match(artifact, /\| suite \| not-run \| pass \| pass-both \|/);
    assert.match(artifact, /none — the probe's green is waiver-free/);
  });
});

const redProbeSandbox = () => async () => ({
  exec: async (command, { onLine } = {}) => {
    if (onLine) for (const line of PROBE_RED_OUTPUT.split("\n")) onLine(line);
    return { stdout: "", stderr: "", exitCode: 1 };
  },
  close: async () => ({}),
});

describe("#602/#627 a container-only failure is red: the night files the probe-red repair issue, spends its one repair run, and stops when that repair does not go green", () => {
  let h, gh, prompts, ran, rec, artifact;
  before(async () => {
    h = fixture();
    h.commitStaging("#7: stranded work");
    gh = fakeGh();
    prompts = [];
    const outcome = await runQ(h, {
      gh,
      suiteGate: redGate,
      probeSandbox: redProbeSandbox(),
      run: fakeRun(h, [], prompts),
    });
    ran = outcome;
    rec = probeRecordOf(h);
    artifact = probeArtifactOf(h);
  });
  after(() => h?.cleanup());

  it("spends the one repair run and stops when it does not go green", () => {
    assert.equal(ran.r.exitCode, 1, "a repair that does not go green stops the night");
    assert.equal(ran.r.stopReason, "probe-red repair refused (suite) — nothing published; the refusal is on issue #400");
    assert.equal(prompts.length, 1, "exactly one session: the repair run — no ticket session starts");
    assert.match(prompts[0], /AFK probe-red repair session/);
  });

  it("prints one probe line naming the failing suite", () => {
    assert.equal(probeLines(ran.err).length, 1, "no re-probe runs when the repair never landed — the launch prints one probe line");
    assert.match(ran.err, /^==> AFK probe: [0-9a-f]{12} · red · \d+s · failed: suite$/m);
    assert.match(ran.err, /filed repair issue #400 and buying the invocation's one probe-red repair run/);
  });

  it("classifies the suite failure container-only", () => {
    assert.equal(rec.verdict, "red");
    const suite = rec.differential.find((d) => d.step === "suite");
    assert.equal(suite.bucket, "container-only", "a failure present only in the container is classified container-only, never a suite red for tickets");
    assert.deepEqual(rec.failing.map((f) => f.step), ["suite"]);
  });

  it("names the red verdict and the container-only differential in the artifact", () => {
    assert.match(artifact, /verdict: `red@container-linux`/);
    assert.match(artifact, /\| suite \| not-run \| fail \| container-only \|/);
    assert.match(artifact, /unwaivered failures: suite/);
  });

  it("files the session-repairable probe-red issue with its evidence", () => {
    const repair = gh.creates[0];
    assert.equal(repair.title, "AFK container probe is red — suite");
    assert.deepEqual(repair.labels, ["ready-for-agent"], "a failing step is session-repairable (#570's routing)");
    assert.match(repair.body, /afk:probe-red/);
    assert.match(repair.body, /- failing steps: suite/);
    assert.match(repair.body, /- differential: `suite` ran not-run on the host and fail in the container — container-only/);
    assert.match(repair.body, /- vito\/back-end — cmd exited 1/, "the parsed failing test rides the issue");
    assert.match(repair.body, /never a `#<n>:` subject/);
    assert.match(repair.body, /\.sandcastle\/container-probe\.json/, "the issue names the record");
    assert.match(repair.body, /\.sandcastle\/outbox\/probe\.md/, "the issue names the outbox artifact");
  });

  it("lands the refusal once on the repair issue", () => {
    assert.equal(gh.comments.length, 1, "the refusal lands once, on the repair issue");
    assert.equal(gh.comments[0].number, 400);
    assert.match(gh.comments[0].body, /The probe-red repair did not go green: the boundary refused \(suite\)/);
  });

  it("files the merge-blocked bug for the strand that survives the refused repair", () => {
    const bug = gh.creates[1];
    assert.ok(bug, "the strand survives the refused repair, and the exit files the merge-blocked bug");
    assert.match(bug.body, /container probe red .*container-only: suite/, "the bug names the failure as container-only");
    assert.match(bug.body, /\.sandcastle\/container-probe\.json/, "the bug names the record");
    assert.match(bug.body, /\.sandcastle\/outbox\/probe\.md/, "the bug names the outbox artifact");
  });
});

test("#1411 a container probe that crashes refuses the night with an unknown kind before any session starts", async () => {
  const root = mkdtempSync(join(tmpdir(), "afkqueue-probephase-"));
  try {
    const state = {};
    const night = {};
    const errOut = { text: "", write(s) { this.text += s; } };
    const res = await probePhase({
      root,
      gates: {},
      outboxDir: join(root, "outbox"),
      baseline: {},
      night,
      now: () => { throw new Error("boom"); },
      errOut,
      out: { write() {} },
      state,
      stop: (why, code) => ({ why, code }),
    });
    assert.equal(res.stopped, true);
    assert.equal(res.exit.why, "container probe crashed — no ticket session starts");
    assert.equal(res.exit.code, 1);
    assert.deepEqual(night.probe, { crashed: "boom" });
    assert.equal(state.lastRefusal.kind, "unknown");
    assert.equal(state.lastRefusal.detail, "container probe phase crashed: boom");
    assert.equal(state.lastRefusal.watchdog, null, "a crashed probe carries no watchdog, and the key says so");
    assert.match(errOut.text, /the container probe phase crashed \(boom\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
