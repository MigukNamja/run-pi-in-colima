import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { LIB, TPL, cliPreflight, preflightRun, runAfksyncScript, withAfksyncRepo } from "./afksync-helpers.mjs";
import { nonRepoDir } from "../../../../harness/lib/nonrepodir.mjs";

test("preflight passes a clean clone (rc 0, silent)", () => {
  const h = withAfksyncRepo("clean");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 0);
    assert.equal(r.stderr, "");
  } finally {
    h.cleanup();
  }
});

const REFUSALS = [
  { state: "dirty", why: "a dirty clone (the #158 root-cause case)", text: [/REFUSAL: uncommitted changes/, /commit or stash/] },
  { state: "mid-merge", why: "a mid-merge clone (MERGE_HEAD set)", text: [/merge is already in progress/, /git merge --abort/] },
  { state: "lock", why: "a stale index.lock with the only-when-no-git-process warning", text: [/index\.lock exists/, /no git process is running/] },
  { state: "detached", why: "a detached HEAD", text: [/detached HEAD/, /git checkout/] },
];

for (const c of REFUSALS) {
  test(`preflight refuses ${c.why}`, () => {
    const h = withAfksyncRepo(c.state);
    try {
      const r = preflightRun(h.dir);
      assert.equal(r.status, 9);
      for (const re of c.text) assert.match(r.stderr, re);
    } finally {
      h.cleanup();
    }
  });
}

test("preflight refuses untracked-only changes too — but untracked files are exempt", () => {
  const h = withAfksyncRepo("untracked");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 0, "untracked scratch must NOT refuse — --untracked-files=no is the precision the work order pinned");
  } finally {
    h.cleanup();
  }
});

test("preflight clears a stale AUTO_MERGE ref (nothing in progress) and passes, naming the cleanup", () => {
  const h = withAfksyncRepo("auto-merge");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 0, `stderr was: ${r.stderr}`);
    assert.match(r.stderr, /cleared a stale AUTO_MERGE ref/);
    assert.equal(h.rev("AUTO_MERGE"), null, "the stale ref is gone — the next launch is launch-safe again");
  } finally {
    h.cleanup();
  }
});

test("preflight still refuses a live AUTO_MERGE (MERGE_HEAD set) and keeps the ref", () => {
  const h = withAfksyncRepo("auto-merge-live");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /merge is already in progress/);
    assert.match(r.stderr, /git merge --abort/);
    assert.ok(h.rev("AUTO_MERGE"), "an in-progress operation's AUTO_MERGE is never deleted");
  } finally {
    h.cleanup();
  }
});

test("preflight refuses a stopped cherry-pick or rebase carrying AUTO_MERGE, keeping the ref", () => {
  for (const state of ["cherry-pick", "rebase"]) {
    const h = withAfksyncRepo(state);
    try {
      const r = preflightRun(h.dir);
      assert.equal(r.status, 9, `${state}: stderr was ${r.stderr}`);
      assert.match(r.stderr, /merge is already in progress/);
      assert.ok(h.rev("AUTO_MERGE"), `${state}: the ref belongs to the stopped operation`);
    } finally {
      h.cleanup();
    }
  }
});

test("preflight refuses an unmerged index carrying AUTO_MERGE (a --squash conflict) and keeps the ref", () => {
  const h = withAfksyncRepo("squash-conflict");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /uncommitted changes/);
    assert.ok(h.rev("AUTO_MERGE"), "conflict resolution may rely on AUTO_MERGE — never delete it before the tree is clean");
  } finally {
    h.cleanup();
  }
});

test("preflight refuses a non-repository directory", () => {
  const dir = nonRepoDir("afksync-pf-norepo-");
  try {
    const r = preflightRun(dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /not a git repository/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#158: the launcher sources the module once, at preflight, before the run", () => {
  const tpl = readFileSync(TPL, "utf8");
  const sourceAt = tpl.indexOf("source bin/lib/afksync.sh");
  const pfAt = tpl.indexOf("afksync_preflight");
  const runAt = tpl.indexOf("npx --offline --no tsx .sandcastle/main.mts");
  assert.ok(sourceAt !== -1 && pfAt !== -1 && runAt !== -1);
  assert.ok(pfAt > sourceAt, "the preflight call must follow the source");
  assert.ok(pfAt < runAt, "the preflight must run BEFORE the run — launch-time, not post-mortem");
  assert.equal(tpl.split("source bin/lib/afksync.sh").length - 1, 1, "exactly one source site");
});


const CLI_CASES = [
  { state: "clean", expect: 0, why: "a clean clone is launch-safe" },
  { state: "untracked", expect: 0, why: "untracked scratch stays exempt in CLI mode too" },
  { state: "auto-merge", expect: 0, note: /cleared a stale AUTO_MERGE ref/, why: "a lone AUTO_MERGE is residue — self-heal, then launch", verify: (h) => assert.equal(h.rev("AUTO_MERGE"), null) },
  { state: "dirty", expect: 1, text: [/uncommitted changes/, /commit or stash/] },
  { state: "mid-merge", expect: 1, text: [/merge is already in progress/, /git merge --abort/] },
  { state: "auto-merge-live", expect: 1, text: [/merge is already in progress/], verify: (h) => assert.ok(h.rev("AUTO_MERGE")) },
  { state: "squash-conflict", expect: 1, text: [/uncommitted changes/], verify: (h) => assert.ok(h.rev("AUTO_MERGE")) },
  { state: "lock", expect: 1, text: [/index\.lock exists/, /no git process is running/] },
  { state: "detached", expect: 1, text: [/detached HEAD/, /git checkout/] },
];

for (const c of CLI_CASES) {
  test(`cli --preflight (${c.state}): ${c.expect === 0 ? "exit 0" : "named repair, exit 1"} — ${c.why}`, () => {
    const h = withAfksyncRepo(c.state);
    try {
      const r = cliPreflight(h.dir);
      assert.equal(r.status, c.expect, `stderr was: ${r.stderr}`);
      if (c.expect === 0) {
        if (c.note) assert.match(r.stderr, c.note, `stderr was: ${r.stderr}`);
        else assert.equal(r.stderr, "", "launch-safe must be silent — the refusal text is the non-zero channel");
      } else {
        for (const re of c.text) assert.match(r.stderr, re, `stderr was: ${r.stderr}`);
        assert.equal(r.stdout, "", "refusals are stderr-only");
      }
      if (c.verify) c.verify(h);
    } finally {
      h.cleanup();
    }
  });
}

test("cli --preflight (non-repo): exit 1 with the named repair", () => {
  const dir = nonRepoDir("afksync-cli-norepo-");
  try {
    const r = cliPreflight(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not a git repository/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli: any other argv (or no argv) refuses with the usage — a bare exec must never read as launch-safe", () => {
  const noArgs = spawnSync("bash", [LIB], { encoding: "utf8" });
  assert.equal(noArgs.status, 1);
  assert.match(noArgs.stderr, /usage: bash bin\/lib\/afksync\.sh --preflight/);
  assert.match(noArgs.stderr, /re-run it/);
  const badArg = spawnSync("bash", [LIB, "--preflight-extra"], { encoding: "utf8" });
  assert.equal(badArg.status, 1);
  assert.match(badArg.stderr, /usage: bash bin\/lib\/afksync\.sh --preflight/);
});

test("sourcing the module still defines the CLI function but never dispatches it (the launcher's contract)", () => {
  const r = runAfksyncScript('[[ "$(type -t afksync_cli)" == "function" ]]');
  assert.equal(r.status, 0, "the CLI dispatch must exist as a function after source");
  assert.equal(r.stderr, "", "sourcing must not exec anything — the launcher calls the functions itself");
});
