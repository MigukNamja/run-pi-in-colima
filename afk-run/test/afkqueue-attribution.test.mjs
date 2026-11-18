/**
 * Seam: afkqueue's refusal attribution (#699) — a cleanup refusal is judged against the session's own range
 * (`git diff --name-only <pre-session-tip>..HEAD`) before it is blamed on the session that died. An inherited
 * strand runs the ordinary ladder; a refusal this session introduced stops; a refusal that cannot be attributed
 * stops honestly, never on a guess.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { GOLDEN_PIN, pinRegex } from "../../harness/lib/humanonlypins.mjs";
import { refusalNamedPaths } from "../src/afkblame.mjs";
import { BRANCH, fixture, fakeGh, fakeRun, runQ, redGate } from "./afkqueue-helpers.mjs";

const idle = () => {
  throw new Error("Agent idle for 600 seconds — no output received");
};

const strandOwnedByTwo = (h) => { h.commitStagingAt("src/prior.mjs", "#259: prior", "export {};\n"); h.commitStagingAt(GOLDEN_PIN, "#260: an image pin"); };

async function strandThen(nextRun) {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the pin" }, { number: 261, title: "goes silent" }] });
    const run = fakeRun(h, [() => strandOwnedByTwo(h), nextRun(h), () => idle()]);
    const { r, out, err } = await runQ(h, { humanOnlyEnv: "1", gh, run });
    return { h, gh, r, out, err, strandTip: h.rev(BRANCH) };
  } catch (e) {
    h.cleanup();
    throw e;
  }
}

test("#699 a dead session over an inherited strand is not the culprit — the ticket is retried, then fails alone with the truthful message", async () => {
  const { h, r, out, err } = await strandThen(() => () => idle());
  try {
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 2 }, "the strand's author fails, and the exhausted ticket is the other");
    assert.equal((err.match(/the branch could not land before this session; it is not this session's refusal/g) ?? []).length, 3, "all three silent attempts report the inherited strand, never the dead session's doing");
    assert.doesNotMatch(out, /this session's commits cannot land/);
    assert.match(err, /retrying the same ticket \(attempt 2 of 3\)/, "the ordinary retry ladder still runs");
    assert.doesNotMatch(out, /the environment cannot run a session/, "#715: one ticket's exhausted attempts never read as an environment fault");
    assert.match(err, /stranded commits on afk\/staging \(tip [0-9a-f]{7}, 2 commits\) — merge-blocked bug #400 filed \(label ready-for-human\)/, "the strand is preserved and filed, untouched");
    assert.equal(h.git(["rev-list", "--count", `main..${BRANCH}`]), "2", "the dead session added nothing to the strand");
    assert.match(h.git(["diff", "--name-only", `main..${BRANCH}`]), new RegExp(`^${pinRegex(GOLDEN_PIN).source}$`, "m"));
  } finally {
    h.cleanup();
  }
});

test("#699 a clean commit on top of an inherited strand is not the culprit — the changed tip alone proves nothing", async () => {
  const { h, r, out, err, strandTip } = await strandThen((fx) => () => {
    fx.commitStaging("#261: a clean commit on the inherited strand");
    idle();
  });
  try {
    assert.equal(r.exitCode, 1);
    assert.match(err, /the branch could not land before this session; it is not this session's refusal/, "the refusal is the strand's, not the session's");
    assert.doesNotMatch(err, /own commits touch the refused path/, "the session's clean file is not refused");
    assert.equal(h.git(["rev-list", "--count", `main..${BRANCH}`]), "3", "the session did move the tip");
    assert.notEqual(strandTip, null);
    assert.match(h.git(["diff", "--name-only", `main..${BRANCH}`]), /f-\d+\.txt/);
  } finally {
    h.cleanup();
  }
});

test("#699 a refusal naming no path cannot be attributed — the night stops honestly instead of blaming the dead session", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 262, title: "a" }] });
    const run = fakeRun(h, [() => {
      h.commitStaging("#262: the work");
      idle();
    }]);
    const { r, out, err } = await runQ(h, { humanOnlyEnv: "1", gh, run, suiteGate: redGate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(out, /stop: sync refused \(suite\) — the refusal cannot be attributed to this session/);
    assert.match(err, /AFK queue: sync refused \(suite\) — the refusal cannot be attributed to this session/);
    assert.doesNotMatch(out, /it is not this session's refusal/);
    assert.doesNotMatch(err, /own commits touch the refused path/);
  } finally {
    h.cleanup();
  }
});

test("#699 a named path both inherited and touched by the session stays unattributed — the honest stop, never a guess", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the pin" }, { number: 261, title: "edits the pin too" }] });
    const run = fakeRun(h, [
      () => strandOwnedByTwo(h),
      () => {
        h.commitStagingAt(GOLDEN_PIN, "#261: edits the same pin", "#261\n");
        idle();
      },
    ]);
    const { r, out, err } = await runQ(h, { humanOnlyEnv: "1", gh, run });
    assert.equal(r.exitCode, 1);
    assert.match(out, /stop: sync refused \(capability\) — the refusal cannot be attributed to this session/);
    assert.match(err, /the refusal cannot be attributed to this session; the strand is kept and the repair guide is above/);
    assert.doesNotMatch(out, /this session's commits cannot land/);
    assert.doesNotMatch(out, /it is not this session's refusal/);
  } finally {
    h.cleanup();
  }
});

test("#710 an untraceable refusal names its shell paths as the boundary prints them (#710)", () => {
  const real = "diffcov: refuse (untraceable) — untraceable: .github/scripts/foo.sh — no tracer for shell outside bin/ (needs a human landing)";
  assert.deepEqual(refusalNamedPaths(real), [".github/scripts/foo.sh"]);
  assert.deepEqual(refusalNamedPaths("    untraceable: a.sh, dir/b.sh"), ["a.sh", "dir/b.sh"]);
  assert.deepEqual(refusalNamedPaths(null), []);
});
