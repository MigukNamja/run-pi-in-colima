/**
 * #831: a health-only red names its step, records its findings and its pinned range, and the repair issue reproduces it
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixture, writeNote, fakeGh, fakeRun, runQ, baselineRecordOf } from "./afkqueue-helpers.mjs";
import { parseBaselineOutput } from "../../src/afkqueue.mjs";
import { baselineLine } from "../../src/afkq/afkq-baselinerecord.mjs";
import { mainRedTitle } from "../../src/afkq/afkq-mainred-evidence.mjs";

const HEALTH_OUTPUT = "== health\\n   error │ bin/lib/gen.sh:31 │ shipmanifest_ship_generated has 9 independent paths\\n   FAIL health\\n== suite\\n   PASS suite\\n";

function healthGate(envFile) {
  return {
    argv: ["sh", "-c", `printf '${HEALTH_OUTPUT}'; echo "$VERIFY_BASE $VERIFY_HEAD" > ${envFile}; exit 1`],
    timeoutSecs: 5,
    targetSecs: 300,
  };
}

test("#831 a health-only red prints failed: health, never suite; the record pins the range and the findings", async () => {
  const h = fixture();
  try {
    const envFile = join(tmpdir(), `afk831-${process.pid}.env`);
    const gh = fakeGh();
    const run = fakeRun(h, [() => {
      writeNote(h, 400, "could not reproduce — verify passed");
    }]);
    const { err } = await runQ(h, { gh, run, baselineGate: healthGate(envFile) });
    assert.match(err, /==> AFK baseline: [0-9a-f]{12} · red-suite · \d+s · failed: health \(suite passed\)/);
    assert.doesNotMatch(err, /failed: suite/);
    const rec = baselineRecordOf(h);
    assert.equal(rec.verdict, "red-suite");
    assert.equal(rec.failing.step, "health");
    assert.deepEqual(rec.failing.steps, ["health"]);
    assert.match(rec.failing.findings.health.join("\n"), /gen\.sh:31 │ shipmanifest_ship_generated has 9 independent paths/);
    assert.equal(rec.headSha, h.rev("main"));
    assert.equal(rec.baseSha, h.git(["rev-list", "--max-parents=0", "main"]).split("\n").at(-1), "with no earlier green baseline the range starts at the root commit, not at origin/main");
    assert.equal(readFileSync(envFile, "utf8").trim(), `${rec.baseSha} ${rec.headSha}`, "the gate env carries the pinned range");
    const create = gh.creates[0];
    assert.equal(create.title, "AFK main is red — health: bin/lib/gen.sh:31");
    assert.match(create.body, /- failing steps: health \(suite passed\)/);
    assert.match(create.body, /error │ bin\/lib\/gen\.sh:31 │ shipmanifest_ship_generated has 9 independent paths/);
    assert.match(create.body, new RegExp(`VERIFY_BASE=${rec.baseSha} VERIFY_HEAD=${rec.headSha} CI=true npm run verify -- --strict --only health`));
    assert.doesNotMatch(create.body, /failing domain: suite/);
    assert.match(gh.comments.at(-1).body, /classifier\/base mismatch, not a transient or host-specific failure/);
  } finally {
    h.cleanup();
  }
});

test("#831 a record with a null domain never prints suite, and several failing steps are listed", () => {
  const line = baselineLine({ sha: "a".repeat(40), verdict: "red-suite", durationSecs: 3, failing: { step: null, domain: null } });
  assert.match(line, /failed: unparsed$/);
  const parsed = parseBaselineOutput("== health\n   FAIL health\n== ccn\n   FAIL ccn\n== suite\n   PASS suite\n");
  assert.deepEqual(Object.keys(parsed.census).filter((k) => parsed.census[k].outcome === "fail"), ["health", "ccn"]);
  assert.equal(mainRedTitle({ failing: { step: null, domain: null } }), "AFK main is red");
});
