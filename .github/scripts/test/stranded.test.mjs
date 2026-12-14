import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, ".github", "scripts", "stranded-branch-check.mjs");
const NOW_MS = Date.UTC(2026, 0, 15, 12, 0, 0);
const hoursAgo = (h) => new Date(NOW_MS - h * 3600000).toISOString();

function commit(dir, message, dateIso) {
  const opts = { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: dateIso, GIT_COMMITTER_DATE: dateIso } };
  const r = spawnSync("git", ["commit", "-q", "--allow-empty", "-m", message], opts);
  assert.equal(r.status, 0, r.stderr);
}

const gitx = (dir, words) => {
  const r = spawnSync("git", words, { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${words.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
};

function makeFixture({ registryRuns = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "stranded-"));
  gitx(dir, ["init", "-q", "-b", "main"]);
  gitx(dir, ["config", "user.email", "test@example.com"]);
  gitx(dir, ["config", "user.name", "test"]);
  writeFileSync(join(dir, "seed.txt"), "seed\n");
  gitx(dir, ["add", "-A"]);
  gitx(dir, ["commit", "-q", "-m", "seed"]);
  gitx(dir, ["checkout", "-q", "-b", "cez/aaaa1111"]);
  commit(dir, "#901: the stranded fix", hoursAgo(30));
  gitx(dir, ["checkout", "-q", "main"]);
  gitx(dir, ["checkout", "-q", "-b", "cez/bbbb2222"]);
  commit(dir, "#902: fresh work, run may still be alive", hoursAgo(0.2));
  gitx(dir, ["checkout", "-q", "-b", "cez/cccc3333", "main"]);
  commit(dir, "#903: already landed", hoursAgo(1));
  gitx(dir, ["checkout", "-q", "main"]);
  gitx(dir, ["merge", "-q", "--ff-only", "cez/cccc3333"]);
  const registryPath = join(dir, "registry.json");
  if (registryRuns !== null) writeFileSync(registryPath, JSON.stringify(registryRuns));
  return { dir, registryPath };
}

function makeGhStub(dir, issues, failVerb) {
  const record = join(dir, "gh-calls.jsonl");
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STRANDED_RECORD, JSON.stringify(args) + "\\n");
const issues = JSON.parse(process.env.STRANDED_ISSUES);
if (args[0] === "issue" && args[1] === "view") {
  const v = issues[args[2]];
  if (!v) { process.stderr.write("gh: issue not found\\n"); process.exit(1); }
  process.stdout.write(JSON.stringify(v));
  process.exit(0);
}
if (args[0] === "issue" && (args[1] === "comment" || args[1] === "edit")) process.exit(args[1] === "${failVerb}" ? 1 : 0);
process.stderr.write("fake gh: unexpected call " + JSON.stringify(args) + "\\n");
process.exit(2);
`, { mode: 0o755 });
  return { record, env: { STRANDED_RECORD: record, STRANDED_ISSUES: JSON.stringify(issues) } };
}

function runScript(dir, registryPath, ghEnv, words = []) {
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...ghEnv };
  return spawnSync(process.execPath, [SCRIPT, "--registry", registryPath, "--now", String(NOW_MS), ...words], { cwd: dir, encoding: "utf8", env });
}

const calls = (record) => (existsSync(record) ? readFileSync(record, "utf8").trimEnd().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const bodies = (record) => calls(record).filter((c) => c[0] === "issue" && c[1] === "comment").map((c) => c[c.indexOf("--body") + 1]);
const OPEN = { state: "OPEN", comments: [] };

test("#1385 stranded: a dead-run branch is named and its ticket relabeled once; in-flight and landed branches are never named", () => {
  const { dir, registryPath } = makeFixture({ registryRuns: [
    { branch: "cez/aaaa1111", status: "done" },
    { branch: "cez/bbbb2222", status: "running" },
  ] });
  try {
    const gh = makeGhStub(dir, { 901: OPEN });
    const r = runScript(dir, registryPath, gh.env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /stranded: cez\/aaaa1111 tip [0-9a-f]+ idle 30\.\d+h carrying #901/);
    assert.doesNotMatch(r.stdout, /bbbb2222|cccc3333/, "a live run and landed work are never named");
    const recorded = calls(gh.record);
    assert.deepEqual(recorded.map((c) => c.slice(0, 2).join(" ")), ["issue view", "issue comment", "issue edit"]);
    assert.equal(recorded[2][2], "901");
    assert.deepEqual(recorded[2].slice(3), ["--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
    const [body] = bodies(gh.record);
    assert.match(body, /stranded-branch-check: cez\/aaaa1111/);
    assert.match(body, /#901:/);
    assert.match(r.stdout, /done — 1 stranded branch\(es\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1385 stranded: dry-run reports the same findings with zero gh traffic", () => {
  const { dir, registryPath } = makeFixture({ registryRuns: [{ branch: "cez/aaaa1111", status: "done" }] });
  try {
    const gh = makeGhStub(dir, { 901: OPEN });
    const r = runScript(dir, registryPath, gh.env, ["--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /stranded: cez\/aaaa1111 .*would relabel ready-for-human/);
    assert.equal(calls(gh.record).length, 0, "a dry run touches the tracker not at all");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1385 stranded: a ticket that already carries the handoff for that branch is not re-commented", () => {
  const { dir, registryPath } = makeFixture({ registryRuns: [{ branch: "cez/aaaa1111", status: "cancelled" }] });
  try {
    const marker = { state: "OPEN", comments: [{ body: "old note\n\nstranded-branch-check: cez/aaaa1111" }] };
    const gh = makeGhStub(dir, { 901: marker });
    const r = runScript(dir, registryPath, gh.env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /already carries a handoff/);
    assert.deepEqual(calls(gh.record).map((c) => c.slice(0, 2).join(" ")), ["issue view"], "one read, no writes");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1385 stranded: liveness outranks age — a 100h-old tip with a running registry entry is never stranded", () => {
  const { dir, registryPath } = makeFixture({ registryRuns: [
    { branch: "cez/aaaa1111", status: "done" },
    { branch: "cez/bbbb2222", status: "running" },
    { branch: "cez/dddd4444", status: "parked" },
  ] });
  try {
    gitx(dir, ["checkout", "-q", "cez/bbbb2222"]);
    commit(dir, "#902: amended long after the fact", hoursAgo(100));
    gitx(dir, ["checkout", "-q", "-b", "cez/dddd4444"]);
    commit(dir, "#904: an unknown status is never assumed dead", hoursAgo(100));
    const gh = makeGhStub(dir, { 901: OPEN });
    const r = runScript(dir, registryPath, gh.env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /stranded: cez\/aaaa1111/);
    assert.doesNotMatch(r.stdout, /bbbb2222|dddd4444/, "a possibly-alive run is never named, however old its tip");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1385 stranded: with no registry, the configurable age threshold decides — and no commit recency is read as liveness", () => {
  const { dir } = makeFixture({ registryRuns: null });
  try {
    const gh = makeGhStub(dir, { 901: OPEN });
    const missing = join(dir, "no-such-registry.json");
    const r = runScript(dir, missing, gh.env, ["--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /stranded: cez\/aaaa1111/, "the 30h-old tip with no registry is stranded");
    assert.doesNotMatch(r.stdout, /bbbb2222/, "the fresh tip is under the default 24h threshold");
    const held = runScript(dir, missing, gh.env, ["--dry-run", "--threshold", "100"]);
    assert.match(held.stdout, /done — 0 stranded/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1385 stranded: a closed ticket is skipped and a failed tracker read is fail-soft — the run never fails, never deletes, never closes", () => {
  const { dir, registryPath } = makeFixture({ registryRuns: [{ branch: "cez/aaaa1111", status: "done" }] });
  try {
    const closed = makeGhStub(dir, { 901: { state: "CLOSED", comments: [] } });
    const r1 = runScript(dir, registryPath, closed.env);
    assert.equal(r1.status, 0, r1.stderr);
    assert.match(r1.stdout, /#901 is CLOSED — skipped/);
    assert.equal(calls(closed.record).filter((c) => c[1] !== "view").length, 0);
    writeFileSync(join(dir, "gh"), `#!/usr/bin/env node\nprocess.stderr.write("gh: down\\n");\nprocess.exit(1);\n`, { mode: 0o755 });
    const r2 = runScript(dir, registryPath, { STRANDED_RECORD: closed.record, STRANDED_ISSUES: "{}" });
    assert.equal(r2.status, 0, "an unavailable tracker must never fail the scheduled run");
    assert.match(r2.stderr, /tracker state unavailable/);
    for (const c of calls(closed.record)) {
      assert.ok(["view", "comment", "edit"].includes(c[1]), `never a destructive verb: ${JSON.stringify(c)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1385 stranded: --ref and --gh parse, a bad --threshold exits 2, and failed comment or relabel writes stay fail-soft", () => {
  const { dir, registryPath } = makeFixture({ registryRuns: [{ branch: "cez/aaaa1111", status: "done" }] });
  try {
    const gh = makeGhStub(dir, { 901: OPEN });
    assert.equal(runScript(dir, registryPath, gh.env, ["--gh", "gh", "--ref", "main"]).status, 0);
    const bad = runScript(dir, registryPath, gh.env, ["--threshold", "0"]);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /positive number of hours/);
    for (const [verb, msg] of [["comment", /handoff comment failed/], ["edit", /relabel failed after the comment/]]) {
      const r = runScript(dir, registryPath, makeGhStub(dir, { 901: OPEN }, verb).env);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, msg);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

