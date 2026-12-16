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

test("the head of the graph refuses a ticket that is not agent work before anything is claimed", () => {
  has("ticket.pass>agentwork");
  has("agentwork.pass>claim");
  has("agentwork.fail>notagentwork");
});

test("the already-done check sits between ticket and deps", () => {
  has("ticket.pass>agentwork");
  has("claim.pass>alreadydone");
  has("claim.fail>claimed");
  has("alreadydone.pass>landed");
  has("alreadydone.fail>tooldrift");
});

test("the tool-drift check sits between the already-done check and the install, and a stale container ends in environment", () => {
  has("tooldrift.pass>basecheck");
  has("tooldrift.fail>environment");
  has("basecheck.pass>deps");
  has("basecheck.fail>environment");
  assert.ok(!edges.includes("alreadydone.fail>deps"), "no work may start before the container is judged");
  assert.ok(!edges.includes("tooldrift.pass>deps"), "no work may start before the base is judged");
});

test("a no-change verdict ends in success without a PR, and a refused one goes back to implement rather than to a review of nothing", () => {
  has("implement.nochange>nochange");
  has("nochange.pass>landed");
  has("nochange.fail>retries");
  assert.ok(!edges.includes("nochange.fail>review"), "a refused no-change verdict must not spend a review agent on a tree with no commit to review");
});

test("a PR is published between freeids and landed, and a publish failure is classified before it ends", () => {
  has("freeids.pass>publish");
  has("publish.pass>landed");
  has("publish.fail>rebaseconflict");
  has("rebaseconflict.pass>repairs");
  has("rebaseconflict.fail>baserefusal");
  has("baserefusal.pass>environment");
  has("baserefusal.fail>pushenv");
  has("pushenv.fail>pushrepair");
  has("pushrepair.fail>unpublished");
  assert.ok(!edges.includes("freeids.pass>landed"));
  assert.match(yaml.split(/^ {2}- id: /m).find((b) => b.startsWith("baserefusal\n")), /tmp\/base\.refusal/, "the node must read the refusal ship.sh recorded");
});

test("a base branch that moved out from under the run is rebased before the push and repaired when it does not merge", () => {
  const node = (id) => yaml.split(/^ {2}- id: /m).find((b) => b.startsWith(id + "\n"));
  assert.match(node("rebaseconflict"), /tmp\/rebase\.conflict/, "the node must read the conflict ship.sh recorded");
  assert.match(node("rebaseconflict"), /\n {4}decision: true\n/);
  assert.match(node("fix"), /sync-base/, "the repair session is the only one that may resolve a conflict");
  assert.match(node("committed"), /rebase-merge/, "a rebase left in progress must not pass the commit check");
});

test("a refused push parks on a human ask the repair budget never reaches", () => {
  has("pushenv.pass>pushask");
  has("pushask.approve>pushretry");
  has("pushretry.repeat>publish");
  has("pushretry.exhausted>pushblocked");
  has("pushask.reject>pushblocked");
  const node = (id) => yaml.split(/^ {2}- id: /m).find((b) => b.startsWith(id + "\n"));
  assert.match(node("pushask"), /\n {4}type: gate\.human\n/);
  assert.match(node("pushask"), /\{\{nodes\.pushenv\.output\}\}/, "the ask must carry the reason line the refusal classified");
  assert.match(node("pushask"), /\{\{nodes\.publish\.output\}\}/, "the ask must carry the refused-push output");
  assert.match(node("pushretry"), /\n {4}max: [1-9]\d*\n/, "a re-push the human approved must be bounded");
  assert.match(node("pushblocked"), /\n {4}status: failed\n/);
});

const PROHIBITION = /\b(never|do not|don'?t|dont|no|avoid|forbid(?:den)?|must not|not allowed)\b/i;

const MENTIONS_GH = /\bgh\b/i;

const bannedClauses = (text) =>
  text
    .replace(/\s+/g, " ")
    .split(/(?<=[.;])\s+/)
    .map((clause) => clause.replace(/gh\s+issue\s+close/gi, ""))
    .filter((clause) => MENTIONS_GH.test(clause) && PROHIBITION.test(clause));

const nodePrompt = (block) => {
  const lines = block.split("\n");
  const at = lines.findIndex((l) => /^ {4}prompt:/.test(l));
  if (at < 0) return "";
  const inline = lines[at].replace(/^ {4}prompt:\s*(?:[|>][-+]?\s*)?/, "").trim();
  const body = [];
  for (let i = at + 1; i < lines.length && (/^ {6,}/.test(lines[i]) || lines[i].trim() === ""); i += 1) body.push(lines[i]);
  return [inline, ...body].join("\n").trim();
};

const CONTRACT = [
  [/gh issue close/, "the ban must name gh issue close, not gh"],
  [/comment/i, "reading and commenting on the ticket must stay allowed"],
  [
    /\bpublish\b[^.]*landable|landable[^.]*\bpublish\b/i,
    "the prompt must tie publish to the landing and say a finished ticket is landable",
  ],
];

const agentPrompts = () =>
  yaml
    .split(/^  - id: /m)
    .slice(1)
    .map((block) => ({ id: block.split("\n")[0], text: nodePrompt(block) }))
    .filter((p) => p.text);

test("an agent-node prompt never bans gh outright and always names publish as the lander", () => {
  const prompts = agentPrompts();
  assert.deepEqual(prompts.map((p) => p.id), ["implement", "review", "fix"], "the agent prompts read were not implement, review and fix");
  for (const { id, text } of prompts) {
    assert.deepEqual(bannedClauses(text), [], `${id} carries a blanket gh ban`);
    for (const [pattern, why] of CONTRACT) {
      assert.match(text, pattern, `${id} is missing the landing contract: ${why}`);
    }
  }
});

test("the pin reads a ban wrapped across two prompt lines, and reads none in the contract sentences it must accept", () => {
  assert.deepEqual(bannedClauses("Do not\nrun gh."), ["Do not run gh."], "a ban wrapped over a line break passed");
  assert.deepEqual(
    bannedClauses("`gh issue close` is forbidden — the launcher owns closure. Reading the ticket and commenting on it are allowed."),
    [],
    "the contract itself reads as a ban",
  );
});

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

function repo() {
  const root = mkdtempSync(join(tmpdir(), "ship-"));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  git(root, ["init", "--bare", "-b", "vito", origin]);
  git(root, ["clone", origin, work]);
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.invalid"]]) git(work, ["config", k, v]);
  writeFileSync(join(work, "a"), "1");
  git(work, ["add", "a"]);
  git(work, ["commit", "-m", "init"]);
  git(work, ["push", "origin", "HEAD:vito"]);
  git(work, ["checkout", "-b", "cez/run"]);
  mkdirSync(join(work, "tmp"));
  return work;
}

function run(work, cmd, env = {}) {
  return spawnSync("bash", [ship, cmd], { cwd: work, encoding: "utf8", env: { ...process.env, CEZ_BASE: "vito", CEZ_GITHUB_NUMBER: "7", PATH: `${join(work, "bin")}:${process.env.PATH}`, ...env } });
}

test("a run whose base branch exists only on this machine is refused at the head, and one the remote has is taken", () => {
  const work = repo();
  git(work, ["branch", "cez/local"]);
  const local = run(work, "base-check", { CEZ_BASE: "cez/local" });
  assert.equal(local.status, 1, "a base no PR can be opened against must stop the fork");
  assert.match(local.stdout, /not on origin: the base branch cez\/local, push the base branch \(git push -u origin cez\/local\) or fork this run from main/);
  const prefixed = run(work, "base-check", { CEZ_BASE: "origin/vito" });
  assert.equal(prefixed.status, 0, prefixed.stdout);
  assert.match(prefixed.stdout, /the base branch vito is on origin/);
  git(work, ["push", "origin", "HEAD:main"]);
  const fallback = run(work, "base-check", { CEZ_BASE: "" });
  assert.equal(fallback.status, 0, fallback.stdout);
  assert.match(fallback.stdout, /the base branch main is on origin/);
  git(work, ["remote", "set-url", "origin", join(tmpdir(), "no-such-origin.git")]);
  const unreachable = run(work, "base-check", { CEZ_BASE: "cez/local" });
  assert.equal(unreachable.status, 1, unreachable.stdout);
  assert.match(unreachable.stdout, /cannot reach origin/, "an origin the run cannot reach is no verdict on the base");
});

test("done-check finds a ticket commit on the base, not on a bare branch, and misses an unknown ticket", () => {
  const work = repo();
  git(work, ["checkout", "-b", "other"]);
  writeFileSync(join(work, "b"), "2");
  git(work, ["add", "b"]);
  git(work, ["commit", "-m", "#7: thing"]);
  git(work, ["push", "origin", "other"]);
  git(work, ["checkout", "cez/run"]);
  git(work, ["branch", "-D", "other"]);
  mkdirSync(join(work, "bin"));
  writeFileSync(join(work, "bin", "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const hit = run(work, "done-check");
  assert.equal(hit.status, 1, "a bare branch is not done");
  git(work, ["push", "origin", "origin/other:refs/heads/vito"]);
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
  git(work, ["add", "c"]);
  git(work, ["commit", "-m", "#7: x"]);
  assert.equal(run(work, "no-change").status, 1);
});
