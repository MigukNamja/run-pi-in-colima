/**
 * unknown probes: one retry, a second unknown treated as red, the retry's green standing so the night proceeds
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import {
  fixture, fakeGh, runQ, redGate,
  localExecProbeSandbox, probeRecordOf, probeLines,
} from "./afkqueue-helpers.mjs";

describe("#602 an unknown probe retries once and a second unknown is treated as red", () => {
  let h, gh, ranSession, branches, ran;
  before(async () => {
    h = fixture();
    h.commitStaging("#7: stranded work");
    gh = fakeGh();
    ranSession = false;
    branches = [];
    const probeSandbox = async (opts) => {
      branches.push(opts.branch);
      return {
        exec: async () => {
          throw new Error("docker: the exec died");
        },
        close: async () => ({}),
      };
    };
    const outcome = await runQ(h, {
      gh,
      suiteGate: redGate,
      probeSandbox,
      run: async () => {
        ranSession = true;
        return { iterations: [] };
      },
    });
    ran = outcome;
  });
  after(() => h?.cleanup());

  it("treats the second unknown as red and stops before any session", () => {
    assert.equal(ran.r.exitCode, 1);
    assert.equal(ran.r.stopReason, "container probe unknown — treated as red — no ticket session starts until the repair path has run");
    assert.equal(ranSession, false);
    assert.match(ran.err, /could not produce a verdict \(unknown: docker: the exec died\) — retrying once/);
    assert.equal(probeLines(ran.err).length, 1, "the retry logs progress, the launch still prints exactly one probe line");
    assert.match(ran.err, /^==> AFK probe: [0-9a-f]{12} · unknown · \d+s · no verdict after one retry$/m);
  });

  it("records the unknown verdict with both attempts on fresh branches", () => {
    const rec = probeRecordOf(h);
    assert.equal(rec.verdict, "unknown");
    assert.equal(rec.attempts.length, 2, "unknown retries exactly once");
    assert.notEqual(branches[0], branches[1], "the retry starts a fresh sandbox on a fresh branch");
  });

  it("files a ready-for-human bug an unknown verdict is not session-repairable", () => {
    const create = gh.creates[0];
    assert.ok(create);
    assert.deepEqual(create.labels, ["ready-for-human"], "an unknown verdict is not session-repairable");
  });
});

test("#602 an unknown probe whose retry lands green stands, and the night proceeds", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 186, title: "the work" }] });
    const prompts = [];
    const { r, err } = await runQ(h, {
      gh,
      probeGate: {
        argv: ["sh", "-c", "if [ -f .sandcastle/logs/probe-flag ]; then printf '== deps\\n   PASS deps\\n== suite\\n   PASS suite\\ncontract group: PASS — 2 cross-domain pins\\n'; exit 0; else mkdir -p .sandcastle/logs && touch .sandcastle/logs/probe-flag && sleep 3; fi"],
        timeoutSecs: 1,
      },
      probeSandbox: localExecProbeSandbox(h.dir),
      run: async (args) => {
        prompts.push(args.prompt);
        return { iterations: [{ sessionId: "s1" }] };
      },
    });
    assert.equal(r.exitCode, 0, "an unknown whose retry lands green lets the night proceed");
    assert.equal(prompts.length, 1);
    assert.match(err, /· green · \d+s$/m);
    const rec = probeRecordOf(h);
    assert.equal(rec.verdict, "green");
    assert.equal(rec.attempts.length, 2, "the record keeps both attempts");
  } finally {
    h.cleanup();
  }
});
