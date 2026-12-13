import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcileSubject, versionAtLeast } from "../../src/afksync.mjs";
import { BRANCH, fixture, runSync, greenGate } from "./afksyncrunner-kit.mjs";

test("#483 boundary: a staging branch equal to HEAD with deleteOnSuccess=false is nothing-to-sync (the count gate), not an up-to-date landing", async () => {
  const h = fixture();
  try {
    h.git(["branch", BRANCH]);
    const { r, stderr } = await runSync(h, { deleteOnSuccess: false });
    assert.equal(r.outcome, "nothing-to-sync");
    assert.notEqual(h.rev(BRANCH), null, "the branch survives — nothing was landed");
    assert.doesNotMatch(stderr, /fast-forwarded|deleted|KEPT/);
  } finally {
    h.cleanup();
  }
});

test("#483 boundary: a non-empty AFKREPORT_BASE with an empty base..branch range gates the sync even when HEAD..branch is not empty", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    process.env.AFKREPORT_BASE = BRANCH;
    try {
      const { r } = await runSync(h, { deleteOnSuccess: false });
      assert.equal(r.outcome, "nothing-to-sync", "base..branch is empty even though HEAD..branch carries the strand");
    } finally {
      const prev = process.env.AFKREPORT_BASE;
      if (prev === undefined) delete process.env.AFKREPORT_BASE;
      else process.env.AFKREPORT_BASE = prev;
    }
    assert.equal(h.rev(BRANCH), tip, "the branch and its commits are untouched");
  } finally {
    h.cleanup();
  }
});

test("#483 land: a staging branch checked out in a second worktree refuses deletion — the landing is kept with a WARNING", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const wt = mkdtempSync(join(tmpdir(), "afksync-wt-483-"));
    const add = h.git(["worktree", "add", wt, BRANCH]);
    assert.equal(add.status, 0, add.stderr);
    try {
      const { r, stderr } = await runSync(h, { suiteGate: greenGate });
      assert.equal(r.outcome, "synced");
      assert.equal(r.deleted, false);
      assert.match(stderr, /WARNING: the merge landed but deleting afk\/staging failed/);
      assert.match(stderr, /staging branch KEPT/);
      assert.notEqual(h.rev(BRANCH), null);
    } finally {
      h.git(["worktree", "remove", "--force", wt]);
    }
  } finally {
    h.cleanup();
  }
});

test("#483 reconcileSubject: non-ticket subjects and duplicate ticket numbers are skipped; a ticket-free range falls back to the count", () => {
  const h = fixture();
  try {
    const mk = (subject) => {
      h.git(["checkout", "-q", "-B", BRANCH]);
      writeFileSync(join(h.dir, `f-${Math.random().toString(36).slice(2, 8)}.txt`), "work\n");
      h.git(["add", "-A"]);
      h.git(["commit", "-q", "-m", subject]);
    };
    mk("#481: first ticket work");
    mk("chore: not a ticket");
    mk("#481: more on the same ticket");
    mk("#482: second ticket work");
    h.git(["checkout", "-q", "main"]);
    assert.equal(
      reconcileSubject(h.dir, BRANCH, "main", 4),
      "Reconcile afk/staging into main: #481 first ticket work, #482 second ticket work",
      "the duplicate #481 and the non-ticket subject are skipped",
    );
    assert.equal(reconcileSubject(h.dir, "main", "main", 0), "Reconcile main into main (0 commits)");
  } finally {
    h.cleanup();
  }
});

test("#483 reconcileSubject: the ticket list is truncated with an ellipsis past 240 characters", () => {
  const h = fixture();
  try {
    const mk = (subject) => {
      h.git(["checkout", "-q", "-B", BRANCH]);
      writeFileSync(join(h.dir, `f-${Math.random().toString(36).slice(2, 8)}.txt`), "work\n");
      h.git(["add", "-A"]);
      h.git(["commit", "-q", "-m", subject]);
    };
    mk(`#481: ${"x".repeat(120)}`);
    mk(`#482: ${"y".repeat(120)}`);
    h.git(["checkout", "-q", "main"]);
    assert.equal(
      reconcileSubject(h.dir, BRANCH, "main", 2),
      `Reconcile afk/staging into main: #481 ${"x".repeat(120)} …`,
      "the second ticket would push the subject past 240 characters and is dropped",
    );
  } finally {
    h.cleanup();
  }
});

test("#483 land: a throwing post-merge closure never fails the sync — it warns with the landing intact", async () => {
  const h = fixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { onLanded: async () => { throw new Error("closure exploded"); }, suiteGate: greenGate });
    assert.equal(r.outcome, "synced");
    assert.match(stderr, /WARNING: the post-merge closure step threw \(closure exploded\) — the merge has landed/);
    assert.match(stderr, /staging branch deleted/);
  } finally {
    h.cleanup();
  }
});

test("#529 versionAtLeast: the minimum itself passes (the loop falls through to true) and an unparseable side refuses", () => {
  assert.equal(versionAtLeast("git version 2.38"), true, "every component equal exhausts the loop — the fall-through return is the exact-minimum branch");
  assert.equal(versionAtLeast("git version 2.38.0"), true);
  assert.equal(versionAtLeast("git version 2.37.9"), false);
  assert.equal(versionAtLeast("git version 2.39.5"), true);
  assert.equal(versionAtLeast("git version 2.99"), true);
  assert.equal(versionAtLeast("garbage"), false, "an unparseable version refuses");
  assert.equal(versionAtLeast("git version 2.39.5", "not-a-version"), false, "an unparseable minimum refuses");
  assert.equal(versionAtLeast(null), false);
  assert.equal(versionAtLeast(undefined), false);
});
