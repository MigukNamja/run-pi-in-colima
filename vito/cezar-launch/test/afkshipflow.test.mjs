import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const yaml = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
const ship = resolve("vito/cezar/lib/ship.sh");
const edges = [...yaml.matchAll(/^\s*- \{ from: (\S+), to: (\S+) \}/gm)].map((m) => `${m[1]}>${m[2]}`);
const has = (e) => assert.ok(edges.includes(e), `missing edge ${e}`);

test("the already-done check sits between ticket and deps", () => {
  has("ticket.pass>alreadydone");
  has("alreadydone.pass>landed");
  has("alreadydone.fail>deps");
});

test("a no-change verdict ends in success without a PR", () => {
  has("implement.nochange>nochange");
  has("nochange.pass>landed");
  has("nochange.fail>review");
});

test("a PR is published between freeids and landed, and a publish failure is classified before it ends", () => {
  has("freeids.pass>publish");
  has("publish.pass>landed");
  has("publish.fail>pushrepair");
  has("pushrepair.fail>unpublished");
  assert.ok(!edges.includes("freeids.pass>landed"));
});

const agentNodes = () =>
  yaml
    .split(/^  - id: /m)
    .slice(1)
    .map((block) => ({
      id: block.slice(0, block.indexOf("\n")),
      isAgent: /^ {4}type: agent$/m.test(block),
      continues: block.match(/^ {4}session: \{ continue: (\w+) \}/m)?.[1],
      lines: block.split("\n"),
    }))
    .map((n) => ({ ...n, prompt: promptOf(n.lines) }));

function promptOf(lines) {
  const start = lines.findIndex((l) => l.startsWith("    prompt: |"));
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() === "" || l.startsWith("      ")) out.push(l.trim());
    else break;
  }
  return out.join(" ");
}

const GH_CONTRACT = [
  ["forbid closing only", /never `gh issue close`/i],
  ["permit reading and commenting", /`gh` is for reading and commenting/i],
  ["name publish as the owner of the push and the PR", /`publish` node owns the push and the PR/i],
];

test("an agent prompt states the gh and publish contract, never a blanket gh ban", () => {
  const nodes = agentNodes();
  const agents = nodes.filter((n) => n.isAgent);
  assert.ok(agents.length > 0, "the workflow must carry at least one agent node");
  for (const n of agents) {
    const seen = n.continues ? `${nodes.find((m) => m.id === n.continues)?.prompt ?? ""} ${n.prompt}` : n.prompt;
    assert.ok(seen.length > 0, `node ${n.id} has no prompt to check`);
    assert.doesNotMatch(seen, /never run gh/i, `node ${n.id} regressed to a blanket gh ban`);
    for (const [what, re] of GH_CONTRACT) assert.match(seen, re, `node ${n.id} dropped the contract line that does ${what}`);
  }
});

function git(cwd, ...a) {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

function repo() {
  const root = mkdtempSync(join(tmpdir(), "ship-"));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  git(root, "init", "--bare", "-b", "vito", origin);
  git(root, "clone", origin, work);
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.invalid"]]) git(work, "config", k, v);
  writeFileSync(join(work, "a"), "1");
  git(work, "add", "a");
  git(work, "commit", "-m", "init");
  git(work, "push", "origin", "HEAD:vito");
  git(work, "checkout", "-b", "cez/run");
  mkdirSync(join(work, "tmp"));
  return work;
}

function run(work, cmd, env = {}) {
  return spawnSync("bash", [ship, cmd], { cwd: work, encoding: "utf8", env: { ...process.env, CEZ_BASE: "vito", CEZ_GITHUB_NUMBER: "7", PATH: `${join(work, "bin")}:${process.env.PATH}`, ...env } });
}

test("done-check finds a ticket commit on the base, not on a bare branch, and misses an unknown ticket", () => {
  const work = repo();
  git(work, "checkout", "-b", "other");
  writeFileSync(join(work, "b"), "2");
  git(work, "add", "b");
  git(work, "commit", "-m", "#7: thing");
  git(work, "push", "origin", "other");
  git(work, "checkout", "cez/run");
  git(work, "branch", "-D", "other");
  mkdirSync(join(work, "bin"));
  writeFileSync(join(work, "bin", "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const hit = run(work, "done-check");
  assert.equal(hit.status, 1, "a bare branch is not done");
  git(work, "push", "origin", "origin/other:refs/heads/vito");
  const base = run(work, "done-check");
  assert.equal(base.status, 0, base.stdout);
  assert.match(base.stdout, /merged into origin\/vito/);
  const miss = run(work, "done-check", { CEZ_GITHUB_NUMBER: "8" });
  assert.equal(miss.status, 1, miss.stdout);
});

test("no-change passes on a clean tree at the fork point and fails after a commit", () => {
  const work = repo();
  const sha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: work, encoding: "utf8" }).stdout.trim();
  writeFileSync(join(work, "tmp", "fork.sha"), sha);
  assert.equal(run(work, "no-change").status, 1, "no proof, not done");
  writeFileSync(join(work, "tmp", "nochange.proof"), "commit deadbeef\n");
  assert.equal(run(work, "no-change").status, 1, "unknown proof commit, not done");
  writeFileSync(join(work, "tmp", "nochange.proof"), `commit ${sha}\n`);
  assert.equal(run(work, "no-change").status, 0);
  writeFileSync(join(work, "c"), "3");
  git(work, "add", "c");
  git(work, "commit", "-m", "#7: x");
  assert.equal(run(work, "no-change").status, 1);
});
