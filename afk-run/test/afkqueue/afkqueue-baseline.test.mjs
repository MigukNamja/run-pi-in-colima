/**
 * the host baseline: one line and a sha/verdict/census record before the first pick; a red suite files the main-red repair issue and its evidence
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fixture, writeNote, fakeGh, fakeRun,
  runQ, baselineRecordOf, baselineLines,
} from "./afkqueue-helpers.mjs";

test("#601 the host baseline runs before the first pick: one line, a record with sha/verdict/census, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const run = fakeRun(h);
    const prompts = [];
    const runWrapped = async (args) => {
      prompts.push(args.prompt);
      return { iterations: [{ sessionId: "s1" }] };
    };
    const { r, err } = await runQ(h, { gh, run: runWrapped });
    assert.equal(r.exitCode, 0, "a green baseline does not stop the night");
    assert.equal(r.stopReason, "no unblocked, untried ticket");
    assert.equal(baselineLines(err).length, 1, "a launch prints exactly one baseline line");
    assert.match(err, /^==> AFK baseline: [0-9a-f]{12} · green · \d+s$/m);
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "green");
    assert.equal(rec.sha, h.rev("main"), "the record pins the host tip the baseline judged");
    assert.equal(rec.targetSecs, 300);
    assert.equal(rec.overTarget, false);
    assert.deepEqual(rec.census, {}, "the stub gate prints no mirror lines, so the census is empty");
    assert.deepEqual(rec.logs, [], "a green baseline keeps no captured log");
    assert.deepEqual(rec.failing, null);
    assert.ok(rec.attempts.length === 1 && rec.attempts[0].verdict === "green");
    assert.ok(rec.attempts[0].startedAt && rec.attempts[0].finishedAt && Number.isFinite(rec.attempts[0].durationSecs));
    assert.equal(prompts.length, 1, "the ticket session ran after the green baseline");
    assert.equal(r.stopReason, "no unblocked, untried ticket");
  } finally {
    h.cleanup();
  }
});

test("#606 a red-suite baseline files one repair issue and buys exactly one repair run; the repair landing green continues the night", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the ticket work", body: "the body" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        writeNote(h, 400, "what the repair did");
        h.commitStaging("main-red: fix the suite");
      },
      () => h.commitStaging("#186: the ticket work"),
    ], prompts);
    const { r, err } = await runQ(h, {
      gh,
      run,
      baselineGate: {
        argv: ["sh", "-c", "printf '== suite\\n   FAIL suite\\n   FAIL vito/back-end — cmd exited 1 (verdict null)\\n'; exit 1"],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "the repair run and the ticket session both landed");
    assert.equal(baselineLines(err).length, 1, "no re-baseline tonight — the boundary's green run is the evidence");
    assert.match(err, /==> AFK baseline: [0-9a-f]{12} · red-suite · \d+s · failed: suite:vito\/back-end/);
    assert.match(err, /filed repair issue #400 and buying the invocation's one repair run/);
    assert.match(err, /the main-red repair landed via the boundary — the whole-tree gate's green run is tonight's evidence; the night proceeds \(no re-baseline\)/);
    assert.match(err, /==> AFK probe:/, "the night proceeds past the container probe");
    assert.equal(gh.creates.length, 1, "exactly one repair issue is filed");
    const subjects = h.git(["log", "--format=%s", "main"]).split("\n");
    assert.deepEqual(subjects.slice(0, 2), ["#186: the ticket work", "main-red: fix the suite"], "the repair landed through the boundary like anything else");
    assert.deepEqual(gh.closes.map((c) => c.number), [186], "the repair issue is never closed by the landing — its commits carry no #<n>: prefix");
    assert.ok(!gh.calls.some((c) => c[0] === "issue" && c[1] === "close" && c[2] === "400"));
  } finally {
    h.cleanup();
  }
});

test("#606 the filed repair issue carries the baseline's failing evidence, the failing tests and the ready-for-agent labels", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the ticket work", body: "the body" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        writeNote(h, 400, "what the repair did");
        h.commitStaging("main-red: fix the suite");
      },
      () => h.commitStaging("#186: the ticket work"),
    ], prompts);
    await runQ(h, {
      gh,
      run,
      baselineGate: {
        argv: ["sh", "-c", "printf '== suite\\n   FAIL suite\\n   FAIL vito/back-end — cmd exited 1 (verdict null)\\n'; exit 1"],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    const create = gh.creates[0];
    assert.equal(create.title, "AFK main is red — vito/back-end");
    assert.deepEqual(create.labels, ["ready-for-agent"], "the repair issue is agent-actionable (#570's suite routing)");
    assert.match(create.body, /afk:main-red/);
    assert.match(create.body, /- baseline: red-suite at [0-9a-f]{12} \(\d+s\)/);
    assert.match(create.body, /- failing domain: vito\/back-end/);
    assert.match(create.body, /- failing tests:/);
    assert.match(create.body, /- vito\/back-end — cmd exited 1 \(verdict null\)/);
    assert.match(create.body, /install lines are filtered out as capability/);
    assert.match(create.body, /never a `#<n>:` subject/);
    assert.match(create.body, /\.sandcastle\/host-baseline\.json/);
  } finally {
    h.cleanup();
  }
});
