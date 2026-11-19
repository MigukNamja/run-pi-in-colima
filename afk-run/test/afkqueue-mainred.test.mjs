/**
 * the main-red repair session: the evidence-carrying prompt with install lines filtered, the main-red subject vocabulary, the green landing that continues the night and the refusal that stops it
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  buildMainRedRepairPrompt, fixture, writeNote, issueNumber,
  fakeGh, fakeRun, runQ, redGate,
  baselineRecordOf, baselineLines,
} from "./afkqueue-helpers.mjs";

test("#606 the repair session's prompt carries the failing evidence and the main-red subject vocabulary; its outbox note posts to its own issue", async () => {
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
    assert.equal(prompts.length, 2, "one repair session, then the ticket session");
    assert.match(prompts[0], /AFK main-red repair session/);
    assert.match(prompts[0], /issue #400 as this repair's own ticket/);
    assert.match(prompts[0], /- failing domain: vito\/back-end/);
    assert.match(prompts[0], /- vito\/back-end — cmd exited 1 \(verdict null\)/);
    assert.match(prompts[0], /`main-red: <what changed>`/);
    assert.match(prompts[0], /`review: not-needed — repair session`/);
    assert.match(prompts[0], /NEVER a `#<n>:` subject/);
    assert.match(prompts[0], /\/home\/agent\/outbox\/400\.md/);
    assert.match(prompts[0], /print no AFK▶\/AFK⏸\/AFK✘ markers/);
    assert.match(prompts[1], /# AFK run/, "the second session is an ordinary ticket session");
    assert.match(prompts[1], /#186/);
    assert.deepEqual(gh.comments, [{ number: 400, body: "what the repair did" }], "the repair session's outbox note posts to its own issue");
  } finally {
    h.cleanup();
  }
});

test("#606 the repair prompt is the baseline's failing evidence with install lines filtered out, and pins the main-red subject vocabulary", () => {
  const prompt = buildMainRedRepairPrompt({
    issueNumber: 401,
    evidence: [
      "- failing domain: vito/back-end",
      "- failing steps: secrets",
      "- failing tests:",
      "    - vito/back-end — cmd exited 1 (verdict null)",
      "- install lines are filtered out as capability: a step that cannot run here is a host tool gap, never a suite failure to chase",
    ],
    recentCommits: [{ short: "abc1234", subject: "#7: stranded work" }],
  });
  assert.match(prompt, /one repair run per invocation/);
  assert.match(prompt, /issue #401 as this repair's own ticket/);
  assert.match(prompt, /- failing domain: vito\/back-end/);
  assert.match(prompt, /- failing steps: secrets/);
  assert.match(prompt, /- vito\/back-end — cmd exited 1 \(verdict null\)/);
  assert.match(prompt, /install lines are filtered out as capability/);
  assert.match(prompt, /`main-red: <what changed>`/);
  assert.match(prompt, /NEVER a `#<n>:` subject.*borrowed number would silently close a ticket/);
  assert.match(prompt, /\/home\/agent\/outbox\/401\.md/);
  assert.match(prompt, /never comment on or close any issue/);
  assert.match(prompt, /print no AFK▶\/AFK⏸\/AFK✘ markers/);
  assert.match(prompt, /- abc1234 #7: stranded work/, "the recent afk\/staging commits ride the prompt");
  const bare = buildMainRedRepairPrompt({ issueNumber: 402 });
  assert.match(bare, /- \(none\)/, "an empty strand renders as none");
});

test("#606 a repair that does not go green lands nothing: no publish, one refusal comment on its own issue, the night stops", async () => {
  const h = fixture();
  try {
    const before = h.rev("main");
    const gh = fakeGh();
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("main-red: attempt the fix")], prompts);
    const { r, out, err } = await runQ(h, {
      gh,
      suiteGate: redGate,
      run,
      baselineGate: {
        argv: ["sh", "-c", "printf '== suite\\n   FAIL suite\\n   FAIL vito/back-end — cmd exited 1 (verdict null)\\n'; exit 1"],
        timeoutSecs: 5,
        targetSecs: 300,
      },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "main-red repair refused (suite) — nothing published; the refusal is on issue #400");
    assert.match(out, /landed 0 · skipped 0 · absorbed 0 · failed 1 · stranded 1 · bug #401 filed · stop: main-red repair refused/);
    assert.equal(h.rev("main"), before, "main is untouched — a refused repair lands nothing");
    assert.equal(prompts.length, 1, "no ticket session starts — the only session is the repair run");
    assert.match(prompts[0], /AFK main-red repair session/);
    assert.doesNotMatch(err, /==> AFK probe:/, "the night stops before the container probe");
    assert.equal(baselineLines(err).length, 1);
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "red-suite");
    assert.deepEqual(rec.failing, { step: "suite", steps: ["suite"], domain: "vito/back-end", findings: {}, label: "suite:vito/back-end", install: null, actor: "host" });
    assert.deepEqual(rec.census, { suite: { outcome: "fail", install: null } });
    assert.equal(rec.logs.length, 1, "a red baseline keeps its captured log");
    assert.equal(gh.creates.length, 2, "the repair issue and the exit funnel's merge-blocked bug for the stranded fix");
    assert.equal(gh.creates[0].title, "AFK main is red — vito/back-end");
    assert.deepEqual(gh.creates[0].labels, ["ready-for-agent"]);
    assert.deepEqual(gh.creates[1].labels, ["ready-for-agent"], "the stranded fix is a suite-classified strand (#570's routing)");
    assert.equal(gh.comments.length, 1, "exactly one comment, on the repair issue");
    assert.equal(gh.comments[0].number, 400);
    assert.match(gh.comments[0].body, /The main-red repair did not go green: the boundary refused \(suite\) — nothing was published and main is untouched\./);
    assert.match(gh.comments[0].body, /- baseline: host baseline red-suite at [0-9a-f]{12}/);
    assert.match(gh.comments[0].body, /#606/);
    assert.ok(existsSync(join(h.dir, rec.logs[0])), "the baseline's captured log survives as evidence");
  } finally {
    h.cleanup();
  }
});
