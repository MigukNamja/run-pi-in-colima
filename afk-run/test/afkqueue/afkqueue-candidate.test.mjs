/**
 * the landing candidate: staging verbatim when main has not moved, a same-tree strand is no candidate, a conflicting rebase skips with its why
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  candidateDifferential, selectLandingCandidate, BRANCH, fixture,
} from "./afkqueue-helpers.mjs";
import { candidateCrash } from "../../src/afkq/afkq-phases-candidate.mjs";

test("#604 candidateDifferential names the domain buckets over the two candidate censuses", () => {
  const d = candidateDifferential(
    { deps: { outcome: "pass" }, suite: { outcome: "fail" }, secrets: { outcome: "capability" }, health: { outcome: "pass" } },
    { deps: { outcome: "pass" }, suite: { outcome: "pass" }, secrets: { outcome: "capability" }, workflows: { outcome: "fail" } },
  );
  assert.deepEqual(d.map((x) => `${x.step}:${x.bucket}`), [
    "deps:pass-both", "health:host-not-run", "secrets:both", "suite:container-only", "workflows:host-only",
  ]);
  assert.deepEqual(candidateDifferential({ deps: { outcome: "pass" } }, null), [
    { step: "deps", container: "pass", host: "not-run", bucket: "host-not-run" },
  ], "a step the host never produced a verdict for is not a failure — it is missing evidence");
  assert.deepEqual(candidateDifferential(null, null), []);
});

test("#604 selectLandingCandidate: the staging tip verbatim when main hasn't moved, a same-tree strand is no candidate, and a conflicting rebase skips with the named why", () => {
  const h = fixture();
  try {
    assert.equal(selectLandingCandidate(h.dir).candidate, null);
    assert.match(selectLandingCandidate(h.dir).why, /afk\/staging does not exist/);

    h.commitStaging("#7: work");
    const direct = selectLandingCandidate(h.dir);
    assert.equal(direct.why, null);
    assert.equal(direct.candidate.rebased, false, "main hasn't moved — the staging tip itself is the candidate");
    assert.equal(direct.candidate.sha, h.rev(BRANCH));
    assert.equal(direct.candidate.tree, h.rev(`${h.rev(BRANCH)}^{tree}`));
    assert.equal(direct.candidate.mainTip, h.rev("main"));
    assert.equal(direct.candidate.mergeBase, h.rev("main"));
    h.git(["checkout", "-q", BRANCH]);
    h.git(["rm", "-q", "f-1.txt"]);
    h.git(["rm", "-q", "--cached", ".gitignore"]);
    h.git(["commit", "-q", "-m", "#7: reverted to main's tree"]);
    h.git(["checkout", "-q", "main"]);
    const sameTree = selectLandingCandidate(h.dir);
    assert.equal(sameTree.candidate, null);
    assert.match(sameTree.why, /same tree — nothing to pre-verify/, "a strand whose tip holds main's tree is nothing to pre-verify");

    h.commitMain("#9: main moved on");
    h.commitFixed(BRANCH, "the strand edits the shared file", "strand\n");
    h.commitFixed("main", "main edits the shared file", "main\n");
    const conflict = selectLandingCandidate(h.dir);
    assert.equal(conflict.candidate, null);
    assert.match(conflict.why, /conflicts/, "a conflicting rebase skips the phase — never a merge fight to force a candidate");
  } finally { h.cleanup(); }
});

test("#1411 a crashed landing-candidate phase refuses the night with an unknown kind and starts no session", () => {
  const state = {};
  const night = {};
  const errOut = { text: "", write(s) { this.text += s; } };
  const res = candidateCrash({ e: new Error("boom"), state, night, errOut, stop: (why, code) => ({ why, code }) });
  assert.equal(res.stopped, true);
  assert.equal(res.exit.why, "landing candidate crashed — no ticket session starts");
  assert.equal(res.exit.code, 1);
  assert.deepEqual(night.candidate, { crashed: "boom" });
  assert.equal(state.lastRefusal.kind, "unknown");
  assert.equal(state.lastRefusal.detail, "landing-candidate phase crashed: boom");
  assert.equal(state.lastRefusal.watchdog, null, "a crashed candidate carries no watchdog, and the key says so");
  assert.match(errOut.text, /the landing-candidate phase crashed \(boom\)/);
});
