/**
 * the probe-red repair: its green buys exactly one re-probe, a still-red container is declared red and recorded for the boundary, a capability red files nothing
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fixture, issueNumber, fakeGh, fakeRun,
  runQ, greenGate, redGate, PROBE_GREEN_OUTPUT,
  PROBE_RED_OUTPUT, probeRecordOf, probeLines,
} from "./afkqueue-helpers.mjs";

describe("#627 a probe-red repair that goes green is followed by exactly one re-probe of the repaired tree, and the night proceeds", () => {
  let h, gh, prompts, branches, probes, ran, report, subjects;
  before(async () => {
    h = fixture();
    gh = fakeGh();
    prompts = [];
    branches = [];
    probes = 0;
    const probeSandbox = async (opts) => {
      branches.push(opts.branch);
      probes++;
      const red = probes === 1;
      const lines = (red ? PROBE_RED_OUTPUT : PROBE_GREEN_OUTPUT).split("\n");
      return {
        exec: async (command, { onLine } = {}) => {
          if (onLine) for (const line of lines) onLine(line);
          return { stdout: "", stderr: "", exitCode: red ? 1 : 0 };
        },
        close: async () => ({}),
      };
    };
    const run = fakeRun(h, [() => h.commitStaging("probe-red: deflake the rebase preview")], prompts);
    const outcome = await runQ(h, { gh, suiteGate: greenGate, probeSandbox, run });
    ran = outcome;
    report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    subjects = h.git(["log", "--format=%s", "main"]).split("\n");
  });
  after(() => h?.cleanup());

  it("runs the repair session and lands its green", () => {
    assert.equal(ran.r.exitCode, 0, ran.err);
    assert.equal(prompts.length, 1, "the repair session ran and no ticket session was needed (the queue is empty)");
    assert.match(prompts[0], /AFK probe-red repair session/);
    assert.match(prompts[0], /`probe-red: <what changed>`/);
    assert.match(prompts[0], /`review: not-needed — repair session`/);
    assert.equal(ran.r.summary.landed, 1, "the repair's green landing counts as landed");
    assert.equal(subjects[0], "probe-red: deflake the rebase preview", "the repair landed through the boundary like anything else");
    assert.deepEqual(gh.closes, [], "the repair issue is never closed by the landing — its commits carry no #<n>: prefix");
  });

  it("re-probes the repaired tree exactly once on a fresh branch", () => {
    assert.equal(probes, 2, "exactly one re-probe of the repaired tree");
    assert.notEqual(branches[0], branches[1], "the re-probe works a fresh throwaway branch");
  });

  it("prints the red probe and the green re-probe, and names the re-probe in the night report", () => {
    const lines = probeLines(ran.err);
    assert.equal(lines.length, 2, "the launch prints the red probe and the re-probe");
    assert.match(lines[0], /· red · \d+s · failed: suite$/);
    assert.match(lines[1], /· green · \d+s$/);
    assert.match(ran.err, /the probe-red repair landed via the boundary — the container probe runs once more on the repaired tree/);
    assert.equal(probeRecordOf(h).verdict, "green", "the record carries the re-probe's verdict");
    assert.match(report, /- P1 container probe: green in \d+s — after a probe-red repair \(first verdict red: suite; repair issue #400/);
  });
});

describe("#627 a repair that does not turn the container green is declared red: the night continues and the failing set is recorded for the boundary", () => {
  let h, gh, prompts, ran, rec, report, subjects;
  before(async () => {
    h = fixture();
    gh = fakeGh({ issues: [{ number: 7, title: "the ticket the night still works" }] });
    prompts = [];
    let probes = 0;
    const probeSandbox = async () => {
      probes++;
      const red = probes === 1 || probes === 2;
      const lines = (red ? PROBE_RED_OUTPUT : PROBE_GREEN_OUTPUT).split("\n");
      return {
        exec: async (command, { onLine } = {}) => {
          if (onLine) for (const line of lines) onLine(line);
          return { stdout: "", stderr: "", exitCode: red ? 1 : 0 };
        },
        close: async () => ({}),
      };
    };
    const run = fakeRun(h, [() => h.commitStaging("probe-red: the repair that does not help"), () => h.commitStaging("#7: the ticket now works")], prompts);
    const outcome = await runQ(h, { gh, suiteGate: greenGate, probeSandbox, run });
    ran = outcome;
    rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "known-container-red.json"), "utf8"));
    report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    subjects = h.git(["log", "--format=%s", "main"]).split("\n");
  });
  after(() => h?.cleanup());

  it("continues to the ticket session through the declared red", () => {
    assert.equal(ran.r.exitCode, 0, `a declared-red night does not stop: ${ran.err}`);
    assert.equal(ran.r.stopReason, "no unblocked, untried ticket");
    assert.equal(prompts.length, 2, "the repair session and then the ticket session — the night continued");
    assert.match(prompts[1], /#7/, "the second prompt is the ticket's");
    assert.equal(ran.r.summary.landed, 2, "the repair landed and so did the ticket — the declared red is not a landing freeze");
    assert.deepEqual(subjects.slice(0, 2), ["#7: the ticket now works", "probe-red: the repair that does not help"]);
  });

  it("says the container is still red and records the failing set for the boundary", () => {
    assert.match(ran.err, /declared red for this night/);
    assert.match(ran.err, /the container is still red after the repair \(suite\)/);
    assert.equal(probeLines(ran.err).length, 2, "the launch's probe and its one re-probe");
    assert.equal(rec.version, 1);
    assert.deepEqual(rec.steps, ["suite"], "the declared baseline is the failing STEP set, recorded by the launcher");
    assert.deepEqual(rec.tests, ["vito/back-end"], "and the parsed failing tests, so a new one cannot hide behind an already-red step");
    assert.equal(rec.issueNumber, 400);
    assert.match(rec.decision, /a landing is refused if the container's failing set grows/);
    assert.match(report, /DECLARED RED container \(steps: suite, tests: vito\/back-end/);
  });
});

test("#627 a capability-red probe files no probe-red repair issue and spends no session — an image gap is not session-repairable", async () => {
  const h = fixture();
  try {
    const gh = fakeGh();
    let ran = false;
    const { r } = await runQ(h, {
      humanOnlyEnv: "1",
      gh,
      suiteGate: redGate,
      probeSandbox: async () => ({
        exec: async (command, { onLine } = {}) => {
          if (onLine) onLine("== canary");
          if (onLine) onLine("   FAIL canary — the step cannot run here: install a container environment that can run the suites (rebuild the image: bin/afk.sh)");
          return { stdout: "", stderr: "", exitCode: 1 };
        },
        close: async () => ({}),
      }),
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "container probe red — no ticket session starts until the repair path has run");
    assert.equal(ran, false, "a capability refusal never spends a session");
    assert.deepEqual(probeRecordOf(h).failing.map((f) => f.outcome), ["capability"]);
    assert.deepEqual(gh.creates, [], "no repair issue and no strand bug — the capability refusal is reported, not queued");
  } finally {
    h.cleanup();
  }
});
