/**
 * Seam: the pick-time scope refusal (#865) — a declared scope that meets the
 * human-only lock is skipped, relabeled and commented once, fail-closed.
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGh, pickNext } from "../afkqueue/afkqueue-helpers.mjs";
import { scopeBlockFromBody } from "../../src/scopenotice.mjs";
import { scopeOverlap, scopeParts } from "../../src/afkq/afkq-scopeguard.mjs";

const LOCKED = ["test/a.sh", "test/b.sh", "bin/lib/x.sh"];
const block = (lines) => `## Scope\n\n\`\`\`paths\n${lines.join("\n")}\n\`\`\`\n`;
const overlapOf = (lines) => scopeOverlap(scopeParts(block(lines)), LOCKED);

function root(paths = LOCKED) {
  const dir = mkdtempSync(join(tmpdir(), "scopeguard-"));
  mkdirSync(join(dir, ".github/scripts"), { recursive: true });
  writeFileSync(join(dir, ".github/scripts/dependency-surface.json"), JSON.stringify({ paths: [{ path: "package-lock.json" }], manifests: [] }));
  if (paths !== null) writeFileSync(join(dir, ".github/scripts/human-only-paths.json"), JSON.stringify({ paths: paths.map((path) => ({ path })) }));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const sink = () => {
  const lines = [];
  return { lines, write: lines.push.bind(lines) };
};
const PICK = { humanOnly: true, landed: new Set() };

test("#865: equal, under and contains overlaps name the locked path", () => {
  assert.deepEqual(overlapOf(["test/a.sh"]).overlap, ["test/a.sh"]);
  assert.deepEqual(overlapOf(["./test/a.sh/extra/"]).overlap, ["test/a.sh"]);
  assert.deepEqual(overlapOf(["bin/lib/x.sh/y"]).overlap, ["bin/lib/x.sh"]);
  assert.deepEqual(overlapOf(["bin/"]).overlap, ["bin/lib/x.sh"]);
});

test("#865: segments are whole — test never matches testdata", () => {
  assert.deepEqual(overlapOf(["testdata/", "tes"]).overlap, []);
  assert.deepEqual(scopeOverlap({ paths: ["test/a.sh"] }, ["testdata/a.sh"]).overlap, []);
});

test("#865: a glob line is refused with the stated reason", () => {
  const r = overlapOf(["test/*"]);
  assert.deepEqual(r.overlap, []);
  assert.match(r.errors[0], /unsupported glob — declare literal paths/);
});

test("#865: a valid excludes line subtracts only a locked file under a declared folder", () => {
  assert.deepEqual(overlapOf(["test/", "# excludes: test/a.sh", "# excludes: test/b.sh"]), { overlap: [], errors: [] });
  const partial = overlapOf(["test/", "# excludes: test/a.sh"]);
  assert.deepEqual(partial.overlap, ["test/b.sh"]);
  const nothing = overlapOf(["docs/", "# excludes: test/a.sh"]);
  assert.match(nothing.errors[0], /not a locked path under a declared folder/);
  assert.match(overlapOf(["test/", "# excludes: test/zzz.sh"]).errors[0], /test\/zzz\.sh/);
  const exact = overlapOf(["test/a.sh", "test/", "# excludes: test/b.sh"]);
  assert.deepEqual(exact.overlap, ["test/a.sh"]);
  assert.deepEqual(overlapOf(["test/a.sh", "# excludes: test/a.sh"]).overlap, ["test/a.sh"]);
});

test("#865: scopeBlockFromBody ignores an excludes line, scopeParts keeps it", () => {
  const body = block(["a", "# excludes: b", "# note", "c"]);
  assert.deepEqual(scopeBlockFromBody(body), ["a", "c"]);
  assert.deepEqual(scopeParts(body), { paths: ["a", "c"], excludes: ["b"] });
  assert.equal(scopeParts("nothing"), null);
});

test("#2211: a blank excludes line is skipped the way a blank path line is, never asserted on", () => {
  assert.deepEqual(scopeParts(block(["test/", "# excludes:", "# excludes:    ", "# excludes: test/a.sh"])), { paths: ["test/"], excludes: ["test/a.sh"] });
  assert.deepEqual(scopeOverlap(scopeParts(block(["test/", "# excludes:"])), LOCKED), { overlap: ["test/a.sh", "test/b.sh"], errors: [] });
});

test("#2211: an empty excludes line no longer halts the night — the malformed ticket is refused, the plain one is picked", async () => {
  const r = root();
  try {
    const gh = fakeGh({ issues: [{ number: 5, title: "malformed", body: block(["test/", "# excludes:"]), labels: ["ready-for-agent"] }, { number: 6, title: "plain", body: "no scope" }] });
    const pick = await pickNext(gh, { repoRoot: r.dir, ...PICK, errOut: sink() });
    assert.equal(pick.issue.number, 6);
    assert.equal(gh.edits.length, 1);
    assert.match(gh.comments[0].body, /test\/a\.sh/);
  } finally {
    r.done();
  }
});

test("#2211: a scope judgment that throws skips the ticket with a named reason and the night continues", async () => {
  const r = root();
  try {
    const gh = fakeGh({ issues: [{ number: 5, title: "unparseable", body: 42, labels: ["ready-for-agent"] }, { number: 6, title: "plain", body: "no scope" }] });
    const errOut = sink();
    const pick = await pickNext(gh, { repoRoot: r.dir, ...PICK, errOut });
    assert.equal(pick.issue.number, 6);
    assert.match(errOut.lines.join(""), /#5 skipped — its scope judgment failed/);
    assert.equal(gh.edits.length, 0);
  } finally {
    r.done();
  }
});

const tracker = (extra = {}) => fakeGh({ issues: [{ number: 5, title: "scoped", body: block(["test/"]), labels: ["ready-for-agent"] }, { number: 6, title: "plain", body: "no scope" }], ...extra });

describe("#865: lock ON refuses, relabels and comments once; a repeat listing adds nothing", () => {
  let r, gh, tried, errOut, first, second, again;
  before(async () => {
    r = root();
    gh = tracker();
    tried = new Set();
    errOut = sink();
    first = await pickNext(gh, { repoRoot: r.dir, tried, ...PICK, errOut });
    second = await pickNext(gh, { repoRoot: r.dir, tried, ...PICK, errOut });
    again = await pickNext(gh, { repoRoot: r.dir, tried: new Set(), ...PICK, errOut });
  });
  after(() => r?.done());

  it("refuses the locked ticket and picks the plain one", () => {
    assert.equal(first.issue.number, 6);
    assert.ok(tried.has(5));
    assert.equal(second.issue.number, 6);
  });

  it("relabels and comments the locked ticket exactly once", () => {
    assert.equal(gh.edits.length, 1);
    assert.deepEqual([gh.edits[0].addLabel, gh.edits[0].removeLabel], ["ready-for-human", "ready-for-agent"]);
    assert.equal(gh.comments.length, 1);
    assert.match(gh.comments[0].body, /test\/a\.sh/);
    assert.match(gh.comments[0].body, /test\/b\.sh/);
  });

  it("adds nothing on a repeat listing", () => {
    assert.equal(again.issue.number, 6);
    assert.equal(gh.edits.length, 1);
    assert.equal(gh.comments.length, 1);
  });
});

test("#865: a ticket relabeled ready-for-agent without a fix is re-refused with no new comment", async () => {
  const r = root();
  try {
    const gh = tracker();
    await pickNext(gh, { repoRoot: r.dir, ...PICK, errOut: sink() });
    gh.edits.length = 0;
    const issue = JSON.parse(await gh(["issue", "list"])).find((i) => i.number === 5);
    assert.ok(issue);
    const rawGh = async (args) => {
      if (args[0] === "issue" && args[1] === "view") return JSON.stringify({ labels: [{ name: "ready-for-agent" }], comments: [{ body: gh.comments[0].body, url: "https://x/issues/5#issuecomment-77" }] });
      return gh(args);
    };
    await pickNext(rawGh, { repoRoot: r.dir, ...PICK, errOut: sink() });
    assert.equal(gh.comments.length, 1);
  } finally {
    r.done();
  }
});

test("#865: a changed overlap edits the marker comment in place", async () => {
  const r = root();
  try {
    const gh = tracker();
    const calls = [];
    const wrapped = async (args) => {
      calls.push(args);
      if (args[0] === "issue" && args[1] === "view") return JSON.stringify({ labels: [{ name: "ready-for-agent" }], comments: [{ body: "<!-- afk-scope-refusal: stale -->", url: "https://x/issues/5#issuecomment-77" }] });
      if (args[0] === "api" && args[1] === "-X") return "";
      return gh(args);
    };
    await pickNext(wrapped, { repoRoot: r.dir, ...PICK, errOut: sink() });
    assert.ok(calls.some((a) => a[0] === "api" && /comments\/77$/.test(a[3])));
    assert.equal(gh.comments.length, 0);
  } finally {
    r.done();
  }
});

test("#865: lock OFF does nothing", async () => {
  const r = root();
  try {
    const gh = tracker();
    const pick = await pickNext(gh, { repoRoot: r.dir, errOut: sink(), landed: new Set() });
    assert.equal(pick.issue.number, 5);
    assert.deepEqual([gh.edits.length, gh.comments.length], [0, 0]);
  } finally {
    r.done();
  }
});

test("#865: an unreadable or empty set picks no scoped ticket and relabels nothing", async () => {
  for (const paths of [null, []]) {
    const r = root(paths);
    try {
      const gh = tracker();
      const errOut = sink();
      const pick = await pickNext(gh, { repoRoot: r.dir, ...PICK, errOut });
      assert.equal(pick.issue.number, 6);
      assert.deepEqual([gh.edits.length, gh.comments.length], [0, 0]);
      assert.equal(errOut.lines.length, 1);
    } finally {
      r.done();
    }
  }
});

test("#865: the set is read from repoRoot, not from a ticket worktree", async (t) => {
  const r = root();
  const worktree = root(["elsewhere/file"]);
  t.after(() => {
    r.done();
    worktree.done();
  });
  const gh = tracker();
  const pick = await pickNext(gh, { repoRoot: r.dir, ...PICK, errOut: sink() });
  assert.equal(pick.issue.number, 6);
  assert.equal(gh.edits.length, 1);
});

test("#865: a relabel failure is logged and the ticket is still skipped", async () => {
  const r = root();
  try {
    const gh = tracker({ failEdit: [5] });
    const errOut = sink();
    const pick = await pickNext(gh, { repoRoot: r.dir, ...PICK, errOut });
    assert.equal(pick.issue.number, 6);
    assert.match(errOut.lines.join(""), /failed/);
  } finally {
    r.done();
  }
});

test("#865: a view failure skips without relabeling; an already-human ticket is untouched", async () => {
  const r = root();
  try {
    const failing = tracker({ failView: [5] });
    await pickNext(failing, { repoRoot: r.dir, ...PICK, errOut: sink() });
    assert.equal(failing.edits.length, 0);
    const human = fakeGh({ issues: [{ number: 5, title: "s", body: block(["test/"]), labels: ["ready-for-human"] }] });
    const pick = await pickNext(human, { repoRoot: r.dir, ...PICK, errOut: sink() });
    assert.equal(pick.picked, false);
    assert.deepEqual([human.edits.length, human.comments.length], [0, 0]);
  } finally {
    r.done();
  }
});

test("#943: a ticket declaring a lockfile is refused, relabeled and commented once, whatever AFK_HUMAN_ONLY says", async () => {
  const r = root();
  try {
    for (const humanOnly of [true, false]) {
      const gh = fakeGh({ issues: [{ number: 7, title: "deps", body: block(["package-lock.json"]), labels: ["ready-for-agent"] }, { number: 8, title: "scripts", body: block(["package.json"]) }] });
      const pick = await pickNext(gh, { repoRoot: r.dir, humanOnly, landed: new Set(), errOut: sink() });
      assert.equal(pick.issue.number, 8);
      assert.equal(gh.edits.length, 1);
      assert.equal(gh.edits[0].addLabel, "ready-for-human");
      assert.equal(gh.comments.length, 1);
      assert.match(gh.comments[0].body, /package-lock\.json/);
    }
  } finally {
    r.done();
  }
});
