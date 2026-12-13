import assert from "node:assert/strict";
import { test } from "node:test";
import { parkable, parkedRef, parkCandidateKind, repairSessionsLeft } from "../../src/afkparked-lib.mjs";
import { declineLine } from "../../src/afkparkdecline.mjs";
import { strandBase } from "../../src/afkparkflow.mjs";

const blame = (verdict) => ({ verdict, named: ["afk-run/src/x.mjs"], sessionCount: 1 });

test("parkedRef names the basket by its ticket and refuses any ticket that is not an issue number", () => {
  assert.equal(parkedRef(712), "afk/parked/712");
  assert.throws(() => parkedRef("712"), /not a whole number/);
  assert.throws(() => parkedRef(712.5), /not a whole number/);
  assert.throws(() => parkedRef(null), /not a whole number/);
  assert.throws(() => parkedRef(0), /not positive/);
});

test("a repair session is left until the budget is spent, and only a whole count of sessions is weighed", () => {
  assert.equal(repairSessionsLeft(undefined), true);
  assert.equal(repairSessionsLeft(null), true);
  assert.equal(repairSessionsLeft(1), true);
  assert.equal(repairSessionsLeft(2), false);
  assert.throws(() => repairSessionsLeft("1"), /not a whole number/);
  assert.throws(() => repairSessionsLeft(1.5), /not a whole number/);
  assert.throws(() => repairSessionsLeft(-1), /never wrote/);
});

test("the candidate table answers the kind, and a kind in neither table is not a park candidate", () => {
  assert.equal(parkCandidateKind("untraceable"), true);
  assert.equal(parkCandidateKind("capability"), true);
  assert.equal(parkCandidateKind("coverage"), true);
  assert.equal(parkCandidateKind("no-such-refusal"), false);
  assert.equal(parkCandidateKind(undefined), false);
  assert.throws(() => parkCandidateKind(7), /not text/);
});

test("only the session's own strand parks, and only a budget-gated kind parks once the budget is spent", () => {
  assert.equal(parkable({ verdict: "own", kind: "untraceable" }), true);
  assert.equal(parkable({ verdict: "own", kind: "coverage" }), false);
  assert.equal(parkable({ verdict: "own", kind: "coverage", budgetSpent: true }), true);
  assert.equal(parkable({ verdict: "someone-else", kind: "untraceable" }), false);
  assert.throws(() => parkable({ verdict: "own", kind: 7 }), /not text/);
});

test("the declined-park line prints the start tip in the seven characters it reserves for a sha", () => {
  const settled = {};
  assert.match(
    declineLine({ ticket: 712, kind: "suite", blame: blame("own"), startTip: "0123456789abcdef", declined: settled }),
    /start tip 0123456\./,
  );
  assert.equal(settled.reason, "a suite refusal is not a kind that parks");
  assert.match(
    declineLine({ ticket: 712, kind: "suite", blame: blame("someone-else"), startTip: null, declined: {} }),
    /blame someone-else, 1 refusal-named path\(s\), 1 path\(s\) in the session diff, start tip none\./,
  );
  assert.throws(
    () => declineLine({ ticket: 712, kind: "suite", blame: blame("own"), startTip: {}, declined: {} }),
    /neither a sha nor a number/,
  );
});

test("the strand's own base wins over the session's start tip, and the session's tip only where the night recorded none", () => {
  assert.equal(strandBase({ ticketStartTip: "aaaaaaa" }, "bbbbbbb"), "aaaaaaa");
  assert.equal(strandBase({ ticketStartTip: undefined }, "bbbbbbb"), "bbbbbbb");
  assert.equal(strandBase({}, "bbbbbbb"), "bbbbbbb");
  assert.equal(strandBase({ ticketStartTip: null }, "bbbbbbb"), null);
  assert.throws(() => strandBase(7, "bbbbbbb"), /not a record/);
  assert.throws(() => strandBase({}, 42), /not a sha/);
});
