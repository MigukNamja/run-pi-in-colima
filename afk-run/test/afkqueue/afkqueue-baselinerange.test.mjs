/**
 * #831: a health-only red names its step, records its findings and its pinned range, and the repair issue reproduces it
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixture, writeNote, fakeGh, fakeRun, runQ, baselineRecordOf } from "./afkqueue-helpers.mjs";
import { parseBaselineOutput } from "../../src/afkqueue.mjs";
import { baselineLine } from "../../src/afkq/afkq-baselinerecord.mjs";
import { firstFindingRow } from "../../src/afkq/afkq-baselinerange.mjs";
import { mainRedTitle } from "../../src/afkq/afkq-mainred-evidence.mjs";

const HEALTH_OUTPUT = "== health\\n   error │ bin/lib/gen.sh:31 │ shipmanifest_ship_generated has 9 independent paths\\n   FAIL health\\n== suite\\n   PASS suite\\n";

function healthGate(envFile) {
  return {
    argv: ["sh", "-c", `printf '${HEALTH_OUTPUT}'; echo "$VERIFY_BASE $VERIFY_HEAD" > ${envFile}; exit 1`],
    timeoutSecs: 5,
    targetSecs: 300,
  };
}

describe("#831 a health-only red prints failed: health, never suite; the record pins the range and the findings", () => {
  let h, gh, envFile, ranErr, rec, create;
  before(async () => {
    h = fixture();
    envFile = join(tmpdir(), `afk831-${process.pid}.env`);
    gh = fakeGh();
    const run = fakeRun(h, [() => {
      writeNote(h, 400, "could not reproduce — verify passed");
    }]);
    const outcome = await runQ(h, { gh, run, baselineGate: healthGate(envFile) });
    ranErr = outcome.err;
    rec = baselineRecordOf(h);
    create = gh.creates[0];
  });
  after(() => h?.cleanup());

  it("names health, never suite", () => {
    assert.match(ranErr, /==> AFK baseline: [0-9a-f]{12} · red-suite · \d+s · failed: health \(suite passed\)/);
    assert.doesNotMatch(ranErr, /failed: suite/);
  });

  it("records the step, its findings and the pinned range", () => {
    assert.equal(rec.verdict, "red-suite");
    assert.equal(rec.failing.step, "health");
    assert.deepEqual(rec.failing.steps, ["health"]);
    assert.match(rec.failing.findings.health.join("\n"), /gen\.sh:31 │ shipmanifest_ship_generated has 9 independent paths/);
    assert.equal(rec.headSha, h.rev("main"));
    assert.equal(rec.baseSha, h.git(["rev-list", "--max-parents=0", "main"]).split("\n").at(-1), "with no earlier green baseline the range starts at the root commit, not at origin/main");
    assert.equal(readFileSync(envFile, "utf8").trim(), `${rec.baseSha} ${rec.headSha}`, "the gate env carries the pinned range");
  });

  it("reproduces the failure in the repair issue", () => {
    assert.equal(create.title, "AFK main is red — health: bin/lib/gen.sh:31");
    assert.match(create.body, /- failing steps: health \(suite passed\)/);
    assert.match(create.body, /error │ bin\/lib\/gen\.sh:31 │ shipmanifest_ship_generated has 9 independent paths/);
    assert.match(create.body, new RegExp(`VERIFY_BASE=${rec.baseSha} VERIFY_HEAD=${rec.headSha} CI=true npm run verify -- --strict --only health`));
    assert.doesNotMatch(create.body, /failing domain: suite/);
  });

  it("says the mismatch is not a transient failure", () => {
    assert.match(gh.comments.at(-1).body, /classifier\/base mismatch, not a transient or host-specific failure/);
  });
});

test("#1647 firstFindingRow fills its row through reusable cells, so a skipped row leaves nothing behind", () => {
  assert.deepEqual(
    firstFindingRow({ health: ["   error │ bin/lib/gen.sh:31 │ shipmanifest has │ 9 independent paths"] }),
    { step: null, location: "bin/lib/gen.sh:31", message: "shipmanifest has 9 independent paths" },
    "every cell past the location joins into the message, not just the third",
  );
  assert.deepEqual(
    firstFindingRow({ a: ["x", "error │ loc one │ first"], b: ["error │ loc two │ second"] }),
    { step: null, location: "loc one", message: "first" },
    "an unlocatable row is skipped without leaking its cells into the next one, and step order decides the winner",
  );
  assert.equal(firstFindingRow({ health: ["error │    │ a message"] }), null, "a row with no location names nothing");
  assert.equal(firstFindingRow({ health: ["error │ loc"] }), null, "a row with no message names nothing");
  assert.equal(firstFindingRow({}), null);
  assert.equal(firstFindingRow(undefined), null);
  assert.equal(
    firstFindingRow({ health: "error │ loc │ a message" }),
    null,
    "a value that is not a row list names nothing; flattening the step values would read this string as one row",
  );
});

test("#1647 firstFindingRow's buffers are its own, so a second call starts clean", () => {
  const wide = { health: ["error │ bin/lib/gen.sh:31 │ a │ b"] };
  const thin = { health: ["error │ bin/lib/gen.sh:31 │ "] };
  assert.deepEqual(firstFindingRow(wide), { step: null, location: "bin/lib/gen.sh:31", message: "a b" });
  assert.deepEqual(
    firstFindingRow(thin),
    { step: null, location: "bin/lib/gen.sh:31", message: "" },
    "the wide row's trailing cells do not survive into the next call",
  );
  assert.deepEqual(
    firstFindingRow(wide),
    { step: null, location: "bin/lib/gen.sh:31", message: "a b" },
    "nor does the thin row's empty cell into the call after it",
  );
});

test("#831 a record with a null domain never prints suite, and several failing steps are listed", () => {
  const line = baselineLine({ sha: "a".repeat(40), verdict: "red-suite", durationSecs: 3, failing: { step: null, domain: null } });
  assert.match(line, /failed: unparsed$/);
  const parsed = parseBaselineOutput("== health\n   FAIL health\n== ccn\n   FAIL ccn\n== suite\n   PASS suite\n");
  assert.deepEqual(Object.keys(parsed.census).filter((k) => parsed.census[k].outcome === "fail"), ["health", "ccn"]);
  assert.equal(mainRedTitle({ failing: { step: null, domain: null } }), "AFK main is red");
});
