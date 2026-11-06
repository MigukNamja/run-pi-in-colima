import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT = join(ROOT, ".github", "scripts", "straggler-close.sh");
const WORKFLOWS = join(ROOT, ".github", "workflows");

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "straggler-"));
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  writeFileSync(join(dir, "seed.txt"), "seed\n");
  git("add", "-A");
  git("commit", "-q", "-m", "seed");
  return { dir, git };
}

function makeGhStub(dir, states, { failClose = [] } = {}) {
  const record = join(dir, "gh-calls.jsonl");
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STRAGGLER_RECORD, JSON.stringify(args) + "\\n");
const states = JSON.parse(process.env.STRAGGLER_STATES);
const failClose = JSON.parse(process.env.STRAGGLER_FAIL_CLOSE);
const num = (args.find((a) => /^\\d+$/.test(a)) ?? "").toString();
if (args[0] === "issue" && args[1] === "view") {
  const st = states[num] ?? "OPEN";
  process.stdout.write(st + "\\n");
  process.exit(0);
}
if (args[0] === "issue" && args[1] === "close") {
  if (failClose.includes(num)) {
    process.stderr.write("gh: simulated close failure\\n");
    process.exit(1);
  }
  process.exit(0);
}
process.stderr.write("fake gh: unexpected call " + JSON.stringify(args) + "\\n");
process.exit(2);
`, { mode: 0o755 });
  return { record, env: {
    STRAGGLER_RECORD: record,
    STRAGGLER_STATES: JSON.stringify(states),
    STRAGGLER_FAIL_CLOSE: JSON.stringify(failClose),
  } };
}

function runScript(repo, before, after, ghEnv) {
  const env = { ...process.env, PATH: `${repo}:${process.env.PATH}`, ...ghEnv };
  return spawnSync("bash", [SCRIPT, before, after], { cwd: repo, encoding: "utf8", env });
}

const calls = (record) => readFileSync(record, "utf8").trimEnd().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const closeCalls = (record) => calls(record).filter((c) => c[0] === "issue" && c[1] === "close");
const closeTargets = (record) => closeCalls(record).map((c) => c[2]);
const commentsOf = (record) => closeCalls(record).map((c) => {
  const i = c.indexOf("--comment");
  return i === -1 ? "" : c[i + 1];
});

test("#260 straggler: a landed `#<n>:` subject on an OPEN issue is closed, with the landing evidence in the comment", () => {
  const { dir, git } = makeRepo();
  try {
    const base = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "#260: the ticket work");
    const head = git("rev-parse", "HEAD");
    const gh = makeGhStub(dir, { 260: "OPEN" });
    const r = runScript(dir, base, head, gh.env);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(closeTargets(gh.record), ["260"], "exactly the landed issue is closed");
    const [comment] = commentsOf(gh.record);
    assert.match(comment, /Closed on merge: 1 commit with `#260:` subjects reached main at /);
    assert.match(comment, /push-straggler check, #260/);
    assert.match(r.stderr, /#260 closed on merge \(/);
    assert.match(r.stderr, /done — closed 1, failed 0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#260 straggler: already-closed issues are skipped on a re-push (idempotent); several issues close in first-appearance order", () => {
  const { dir, git } = makeRepo();
  try {
    const base = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "#260: first");
    git("commit", "-q", "--allow-empty", "-m", "#260: follow-up");
    git("commit", "-q", "--allow-empty", "-m", "#261: second ticket");
    git("commit", "-q", "--allow-empty", "-m", "#261: its follow-up");
    const head = git("rev-parse", "HEAD");
    const gh = makeGhStub(dir, { 260: "CLOSED", 261: "OPEN" });
    const r = runScript(dir, base, head, gh.env);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(closeTargets(gh.record), ["261"], "the closed issue is skipped, the open one closes once");
    const [comment] = commentsOf(gh.record);
    assert.match(comment, /2 commits with `#261:` subjects/);
    assert.match(r.stderr, /#260 already closed — skipped/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#260 straggler: tracker state unavailable → the issue stays open, the run still exits 0", () => {
  const { dir, git } = makeRepo();
  try {
    const base = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "#260: landed but the tracker lied");
    const head = git("rev-parse", "HEAD");
    const gh = makeGhStub(dir, {});
    writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(process.env.STRAGGLER_RECORD, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stderr.write("gh: broken\\n");
process.exit(1);
`, { mode: 0o755 });
    const r = runScript(dir, base, head, gh.env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(closeCalls(gh.record).length, 0, "a close must never fire blind");
    assert.match(r.stderr, /tracker state unavailable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#260 straggler: a failed close is logged, never fatal, and retried by the next push", () => {
  const { dir, git } = makeRepo();
  try {
    const base = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "#260: the close call itself fails");
    const head = git("rev-parse", "HEAD");
    const gh = makeGhStub(dir, { 260: "OPEN" }, { failClose: ["260"] });
    const r = runScript(dir, base, head, gh.env);
    assert.equal(r.status, 0, "a failed close must never fail the workflow");
    assert.equal(closeCalls(gh.record).length, 1, "the close was attempted");
    assert.match(r.stderr, /#260: close failed — it stays open; the next landing retries/);
    assert.match(r.stderr, /done — closed 0, failed 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#260 straggler: no `#<n>:` subjects and the whole-number guard (#182's class) → no tracker traffic", () => {
  const { dir, git } = makeRepo();
  try {
    const base = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "plain commit, no convention");
    git("commit", "-q", "--allow-empty", "-m", "#2x: not a number");
    git("commit", "-q", "--allow-empty", "-m", "#260: the real one");
    const head = git("rev-parse", "HEAD");
    const gh = makeGhStub(dir, { 260: "OPEN" });
    const r = runScript(dir, base, head, gh.record ? gh.env : gh.env);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(closeTargets(gh.record), ["260"], "only the whole-number subject closes");
    const views = calls(gh.record).filter((c) => c[0] === "issue" && c[1] === "view");
    assert.equal(views.length, 1, "no speculative lookups for malformed subjects");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#260 straggler: an all-zeros before (new branch) degrades to the single pushed commit", () => {
  const { dir, git } = makeRepo();
  try {
    git("commit", "-q", "--allow-empty", "-m", "#260: the only commit scanned");
    const head = git("rev-parse", "HEAD");
    const gh = makeGhStub(dir, { 260: "OPEN" });
    const r = runScript(dir, "0".repeat(40), head, gh.env);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(closeTargets(gh.record), ["260"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("#366 a hold label keeps a landed-but-open issue open — three reopens closed by this check were three too many", () => {
  const { dir, git } = makeRepo();
  try {
    const base = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "#366: follow-up work on a ticket the human wants held");
    const head = git("rev-parse", "HEAD");
    const gh = makeGhStub(dir, {});
    writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STRAGGLER_RECORD, JSON.stringify(args) + "\\n");
if (args[0] === "issue" && args[1] === "view") {
  process.stdout.write(process.env.STRAGGLER_VIEW + "\\n");
  process.exit(0);
}
if (args[0] === "issue" && args[1] === "close") process.exit(0);
process.stderr.write("fake gh: unexpected call " + JSON.stringify(args) + "\\n");
process.exit(2);
`, { mode: 0o755 });
    for (const [view, closes] of [
      ["OPEN do-not-close", 0],
      ["OPEN needs-triage hold", 0],
      ["OPEN ready-for-agent", 1],
    ]) {
      writeFileSync(gh.record, "");
      const r = runScript(dir, base, head, { ...gh.env, STRAGGLER_VIEW: view });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(closeCalls(gh.record).length, closes, `${JSON.stringify(view)}: ${closes} close call(s) expected`);
      if (closes === 0) assert.match(r.stderr, /#366 held — a hold label/, `${JSON.stringify(view)} must log the hold, not a mystery skip`);
    }
    writeFileSync(gh.record, "");
    const r = runScript(dir, base, head, { ...gh.env, STRAGGLER_VIEW: "OPEN do-not-close" });
    assert.equal(r.status, 0, r.stderr);
    const views = calls(gh.record).filter((c) => c[0] === "issue" && c[1] === "view");
    assert.equal(views.length, 1, "state and labels ride ONE view call — a second lookup doubles the API traffic for a label nobody usually sets");
    assert.ok(views[0].includes("state,labels"), `the single view asks for both (got ${JSON.stringify(views[0])})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#260 straggler workflow: push-to-main trigger, issues:write on the default token, never fails the run", () => {
  const names = readdirSync(WORKFLOWS).sort();
  assert.ok(names.includes("straggler-close.yml"), "the workflow file exists");
  const yml = readFileSync(join(WORKFLOWS, "straggler-close.yml"), "utf8");
  assert.match(yml, /^on:\s*\n\s+push:\s*\n\s+branches: \[main\]/m, "the trigger is a push to main only");
  assert.match(yml, /issues: write/, "closing issues needs issues:write");
  assert.match(yml, /continue-on-error: true/, "bookkeeping must never redden a green push (the #196 rule)");
  assert.match(yml, /GH_TOKEN: \$\{\{ github\.token \}\}/, "the default token — no PAT, no new secrets (the tripwire's token posture)");
  assert.match(yml, /straggler-close\.sh "\$\{\{ github\.event\.before \}\}" "\$\{\{ github\.sha \}\}"/, "the scan range is wired from the push event");
  assert.match(yml, /fetch-depth: 0/, "the range must resolve for a many-commit push");
});
