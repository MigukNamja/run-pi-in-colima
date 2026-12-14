/**
 * unknown baselines: killed runs retry once, a second unknown is red with the retry said out loud, a green retry stands, and the census parses the mirror's transcript
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  parseBaselineOutput, fixture, fakeGh, runQ,
  redGate, baselineRecordOf, baselineLines,
} from "./afkqueue-helpers.mjs";

describe("#601 a killed baseline is unknown, retries once, and a second unknown becomes red-unknown with the retry said out loud", () => {
  let h, gh, ranSession, ran;
  before(async () => {
    h = fixture();
    h.commitStaging("#7: stranded work");
    gh = fakeGh();
    ranSession = false;
    const outcome = await runQ(h, {
      gh,
      suiteGate: redGate,
      run: async () => {
        ranSession = true;
        return { iterations: [] };
      },
      baselineGate: { argv: ["sleep", "3"], timeoutSecs: 1, targetSecs: 300 },
    });
    ran = outcome;
  });
  after(() => h?.cleanup());

  it("stops the night as unknown after exactly one retry", () => {
    assert.equal(ran.r.exitCode, 1);
    assert.equal(ran.r.stopReason, "host baseline unknown — treated as red — no ticket session starts until the repair path has run");
    assert.equal(ranSession, false);
    assert.match(ran.err, /could not produce a verdict \(unknown: killed at the bound\) — retrying once/);
    assert.equal(baselineLines(ran.err).length, 1, "the retry logs progress, the launch still prints exactly one baseline line");
    assert.match(ran.err, /==> AFK baseline: [0-9a-f]{12} · unknown · \d+s · no verdict after one retry/);
  });

  it("records the unknown verdict with both attempts", () => {
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "unknown");
    assert.equal(rec.attempts.length, 2, "unknown retries exactly once");
    assert.deepEqual(rec.failing, null);
  });

  it("files a ready-for-human bug an unknown verdict is not session-repairable", () => {
    const create = gh.creates[0];
    assert.ok(create);
    assert.deepEqual(create.labels, ["ready-for-human"], "an unknown verdict is not session-repairable");
  });
});

test("#601 an unknown baseline whose retry lands green stands, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const prompts = [];
    const { r, err } = await runQ(h, {
      gh,
      run: async (args) => {
        prompts.push(args.prompt);
        return { iterations: [{ sessionId: "s1" }] };
      },
      baselineGate: {
        argv: ["sh", "-c", "if [ -f .sandcastle/logs/baseline-flag ]; then exit 0; else mkdir -p .sandcastle/logs && touch .sandcastle/logs/baseline-flag && sleep 3; fi"],
        timeoutSecs: 1,
        targetSecs: 300,
      },
    });
    assert.equal(r.exitCode, 0);
    assert.equal(prompts.length, 1, "a green retry lets the night proceed");
    assert.equal(r.stopReason, "no unblocked, untried ticket");
    assert.equal(baselineLines(err).length, 1);
    assert.match(err, /· green · \d+s$/m);
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "green");
    assert.equal(rec.attempts.length, 2, "the record keeps both attempts");
    assert.deepEqual(rec.logs, [], "the green verdict deletes the captured logs");
  } finally {
    h.cleanup();
  }
});

test("#601 the census parses the mirror's transcript: step verdicts, the capability step, the skip, and the failing domain outside the step set", () => {
  const transcript = [
    "== deps",
    "   PASS deps",
    "== comments",
    "   PASS comments",
    "== secrets",
    "   FAIL secrets — the step cannot run here: install gitleaks: brew install gitleaks",
    "== workflows",
    "   PASS workflows",
    "== health",
    "   SKIP health — repowise is not installed (advisory when missing)",
    "== complexity",
    "   PASS complexity",
    "== suite",
    "   FAIL suite",
    "   FAIL vito/back-end — cmd exited 1 (verdict null)",
    "   contract group: FAIL — 12 cross-domain pins",
  ].join("\n");
  const parsed = parseBaselineOutput(transcript);
  assert.deepEqual(parsed.census, {
    deps: { outcome: "pass", install: null },
    comments: { outcome: "pass", install: null },
    secrets: { outcome: "capability", install: "install gitleaks: brew install gitleaks" },
    workflows: { outcome: "pass", install: null },
    health: { outcome: "skip", install: null },
    complexity: { outcome: "pass", install: null },
    suite: { outcome: "fail", install: null },
  });
  assert.equal(parsed.failing, "vito/back-end", "the failing domain is a FAIL line outside the mirror's step set");
  assert.equal(parsed.contractFailed, true);

  const killed = parseBaselineOutput("== deps\n   PASS deps\n== suite");
  assert.deepEqual(killed.census, { deps: { outcome: "pass", install: null }, suite: { outcome: "not-run", install: null } }, "a step killed mid-run carries header without verdict");
  assert.equal(killed.failing, null);
  assert.equal(killed.contractFailed, false);

  const contractOnly = parseBaselineOutput("== suite\n   FAIL suite\n   contract group: FAIL — 3 cross-domain pins");
  assert.equal(contractOnly.failing, null);
  assert.equal(contractOnly.contractFailed, true);
});
