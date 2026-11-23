/**
 * Seam: afkqueue's refusal attribution (#699) — a cleanup refusal is judged against the session's own range
 * (`git diff --name-only <pre-session-tip>..HEAD`) before it is blamed on the session that died. An inherited
 * strand runs the ordinary ladder; a refusal this session introduced stops; a refusal that cannot be attributed
 * stops honestly, never on a guess.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { GOLDEN_PIN } from "../../../harness/lib/humanonlypins.mjs";
import { refusalNamedPaths } from "../../src/afkblame.mjs";
import { parkedBranches } from "../../src/afkparked.mjs";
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

test("#699 a refusal over a two-ticket strand parks the whole strand, and the next ticket's dead session is its own failure on a clean staging", async () => {
  const { h, r, out, err } = await strandThen(() => () => idle());
  try {
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 0, skipped: 1, absorbed: 0, failed: 1 });
    assert.deepEqual(parkedBranches(h.dir).map((p) => [p.ticket, p.tickets]), [[260, [259, 260]]]);
    assert.equal(h.rev(BRANCH), null, "nothing of the parked strand is left on staging");
    assert.doesNotMatch(err, /the branch could not land before this session/);
    assert.match(err, /retrying the same ticket \(attempt 2 of 3\)/, "the ordinary retry ladder still runs");
    assert.doesNotMatch(out, /the environment cannot run a session/, "#715: one ticket's exhausted attempts never read as an environment fault");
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

test("#710 an untraceable refusal names its shell paths as the boundary prints them (#710)", () => {
  const real = "diffcov: refuse (untraceable) — untraceable: .github/scripts/foo.sh — no tracer for shell outside bin/ (needs a human landing)";
  assert.deepEqual(refusalNamedPaths(real), [".github/scripts/foo.sh"]);
  assert.deepEqual(refusalNamedPaths("    untraceable: a.sh, dir/b.sh"), ["a.sh", "dir/b.sh"]);
  assert.deepEqual(refusalNamedPaths(null), []);
});
