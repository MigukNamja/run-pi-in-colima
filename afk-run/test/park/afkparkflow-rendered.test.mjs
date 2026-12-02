import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fixture, fakeGh } from "../afkqueue/afkqueue-helpers.mjs";
import { parkSpentStrand, parkedOutcome } from "../../../.sandcastle/afkparkflow.mjs";
import { parkedBranches } from "../../../.sandcastle/afkparked.mjs";

const SHELL = ".github/scripts/foo.sh";
const SYNC = { outcome: "refused", kind: "untraceable", detail: `untraceable: ${SHELL}` };

function setup() {
  const h = fixture();
  h.git(["add", ".gitignore"]);
  h.git(["commit", "-q", "-m", "track the ignore file"]);
  h.commitStagingAt(SHELL, "#710: shell", "echo\n");
  return { h, errOut: { write: () => {} }, gh: fakeGh(), file: async () => ({ number: 9, status: "filed" }) };
}

test("the rendered afkparkflow is byte-identical to its source", () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.equal(read("../../../.sandcastle/afkparkflow.mjs"), read("../../src/afkparkflow.mjs"));
});

test("the rendered parkSpentStrand parks the owner's strand through attemptPark", async () => {
  const { h, errOut, gh, file } = setup();
  try {
    const state = { strand: { ticket: 710, startTip: null } };
    const rec = await parkSpentStrand({ gh, root: h.dir, state, sync: SYNC, budgetSpent: true, file, errOut });
    assert.equal(rec.ticket, 710);
    assert.equal(state.strand, null);
    assert.deepEqual(parkedBranches(h.dir).map((p) => p.ticket), [710]);
  } finally {
    h.cleanup();
  }
});

test("the rendered parkedOutcome parks a refused own strand and continues", async () => {
  const { h, errOut, gh, file } = setup();
  try {
    const turn = { ghFn: gh, root: h.dir, errOut, night: { parkedTonight: [] } };
    const summary = { skipped: 0 };
    const state = { strand: null };
    const res = await parkedOutcome({ sync: SYNC, ticket: 710, turn, startTip: null, state, summary, file });
    assert.deepEqual(res, { next: "continue" });
    assert.deepEqual(turn.night.parkedTonight, [710]);
  } finally {
    h.cleanup();
  }
});
