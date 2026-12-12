/**
 * refusal plumbing: the spent absorb stops clean, a failing deepRequired write warns, gh failures name the subcommand, prompt fallbacks cover empty and unreadable files
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BRANCH, fixture, fakeGh, fakeRun,
  runQ, greenGate,
} from "./afkqueue-helpers.mjs";

test("#587 a second absorb refusal after the one absorb is spent stops the invocation without a further attempt", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }, { number: 262, title: "c" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        h.commitFixed(BRANCH, "#260: the ticket work", "staging\n");
        h.commitFixed("main", "main moved under the run", "main\n");
      },
      () => {},
      () => h.commitStaging("#261: still diverged"),
      () => h.commitStaging("#262: still diverged"),
    ], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 1, err);
    assert.match(out, /stop: absorb failed — the staging branch still refuses to fast-forward; the repair guide is above/);
    assert.equal(prompts.filter((p) => /absorb session/.test(p)).length, 1, "the spent absorb is never retried — the second refusal spends no session");
  } finally {
    h.cleanup();
  }
});

test("#587 a deepRequired write that fails warns, and the landing still closes its ticket", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 300, title: "the work" }] });
    mkdirSync(join(h.dir, ".sandcastle", `deepRequired.${process.pid}.tmp`), { recursive: true });
    const run = fakeRun(h, [() => h.commitStaging("#300: the ticket work")]);
    const deepGate = { argv: ["true"], minTickets: 1, timeoutSecs: 5 };
    const { r, out, err } = await runQ(h, { gh, run, deepGate });
    assert.equal(r.exitCode, 0, err);
    assert.match(
      err,
      /persisting the deepRequired marker failed \(.*\) — the boundary re-derives the deep requirement from the landed count, but a crash mid-test would not re-run the deep test/,
    );
    assert.deepEqual(gh.closes.map((c) => c.number), [300], "the failed marker write does not strand the landing or its ticket");
    assert.match(out, /landed 1/);
  } finally {
    h.cleanup();
  }
});

test("#587 a gh invocation that exits non-zero rejects naming the subcommand and carrying stderr", async () => {
  const h = fixture();
  try {
    const bin = join(h.dir, "bin", "offline-gh");
    writeFileSync(bin, "#!/bin/sh\necho 'tracker down: socket refused' >&2\nexit 9\n");
    chmodSync(bin, 0o755);
    const { r, err } = await runQ(h, { gh: null, ghBin: bin, run: fakeRun(h, []) });
    assert.equal(r.exitCode, 1);
    assert.match(err, /the merge-blocked sweep could not query the tracker \(gh issue list [\s\S]*failed: [\s\S]*tracker down: socket refused\)/);
    assert.match(err, /the pick failed — gh issue list [\s\S]*failed: [\s\S]*tracker down: socket refused/, "an undiagnosed gh failure names the subcommand it tried");
  } finally {
    h.cleanup();
  }
});

test("#587 an escalation whose gh edit fails reports the retry and the sweep continues", async () => {
  const h = fixture();
  try {
    const orphan = "cd".repeat(20);
    const gh = fakeGh({
      issues: [{ number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrepair attempts failed: 2`, labels: ["ready-for-agent"] }],
      failEdit: [420],
    });
    const { r, out, err } = await runQ(h, { gh, run: fakeRun(h, []) });
    assert.equal(r.exitCode, 0, err);
    assert.match(err, /escalating the merge-blocked bug #420 failed — gh: simulated edit failure; neither label nor runbook landed, so it retries at the next sweep\./);
    assert.equal(gh.comments.length, 0, "the runbook posts only after a successful relabel");
    assert.match(out, /stop: no unblocked, untried ticket/, "the failed escalation does not abort the sweep or the invocation");
  } finally {
    h.cleanup();
  }
});

test("#1900 an escalation whose runbook comment fails says the runbook is lost, not that a retry is coming", async () => {
  const h = fixture();
  try {
    const orphan = "cd".repeat(20);
    const gh = fakeGh({
      issues: [{ number: 421, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrepair attempts failed: 2`, labels: ["ready-for-agent"] }],
      failComment: [421],
    });
    const { r, err } = await runQ(h, { gh, run: fakeRun(h, []) });
    assert.equal(r.exitCode, 0, err);
    assert.equal(gh.edits.length, 1, "the relabel landed before the comment failed");
    assert.match(err, /escalating the merge-blocked bug #421 failed — gh: simulated comment failure; the relabel landed and the runbook comment did not/);
    assert.match(err, /paste the runbook this escalation would have posted onto the bug by hand/);
    assert.match(err, /the relabel is the once-per-bug guard and the next sweep will not repost it/);
    assert.doesNotMatch(err, /it retries at the next sweep/, "the landed relabel is the once-per-bug guard, so nothing retries");
  } finally {
    h.cleanup();
  }
});

test("#587 an empty prompt.md falls back to the built-in session body", async () => {
  const h = fixture();
  try {
    writeFileSync(join(h.dir, ".sandcastle", "prompt.md"), "   \n");
    const gh = fakeGh({ issues: [{ number: 300, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#300: the work")], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.match(prompts[0], /Work the ticket in the context block above, then move to the next session the launcher hands you/, "an empty prompt.md falls back to the built-in body");
  } finally {
    h.cleanup();
  }
});

test("#587 an unreadable prompt.md falls back to the built-in session body", async () => {
  const h = fixture();
  try {
    mkdirSync(join(h.dir, ".sandcastle", "prompt.md"));
    const gh = fakeGh({ issues: [{ number: 300, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#300: the work")], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.match(prompts[0], /Work the ticket in the context block above, then move to the next session the launcher hands you/, "an unreadable prompt.md falls back to the built-in body");
  } finally {
    h.cleanup();
  }
});
