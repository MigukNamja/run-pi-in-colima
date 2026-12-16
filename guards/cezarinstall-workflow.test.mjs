import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync, mkdtempSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "./cezarinstall-fixture.mjs";

const yaml = readFileSync(join(ROOT, "vito/cezar/afk-ticket.yaml"), "utf8");
const ids = [...yaml.matchAll(/^ {2}- id: (\w+)$/gm)].map((m) => m[1]);
const edges = [...yaml.matchAll(/^ {2}- \{ from: (\w+)\.(\w+), to: (\w+) \}$/gm)].map((m) => `${m[1]}.${m[2]}>${m[3]}`);

const IDS = ["start", "identity", "ticket", "agentwork", "claim", "alreadydone", "tooldrift", "basecheck", "deps", "baseline", "implement", "iterations", "scopedfix", "retries", "transient", "infraretries", "backoff", "nochange", "cheap", "review", "committed", "scoped", "envfail", "infrascoped", "infragate", "gateenv", "repairs", "ownership", "shape", "wholetree", "covcapture", "covscore", "freeids", "repairctx", "progress", "repairstarved", "fix", "fixiters", "publish", "rebaseconflict", "baserefusal", "pushenv", "pushask", "pushretry", "pushrepair", "landed", "unpublished", "pushblocked", "environment", "infraabandoned", "claimed", "notagentwork", "abandoned"];

test("afk-ticket.yaml pins its node ids", () => {
  assert.deepEqual(ids, IDS);
});

test("afk-ticket.yaml pins its edges: every endpoint is a node and the gate chain is ordered", () => {
  for (const e of edges) {
    const [from, to] = e.split(">");
    assert.ok(ids.includes(from.split(".")[0]) && ids.includes(to), e);
  }
  assert.equal(new Set(edges).size, edges.length);
  const chain = ["scoped.pass>ownership", "ownership.pass>shape", "shape.pass>wholetree", "wholetree.pass>covcapture", "covcapture.pass>covscore", "covscore.pass>freeids", "freeids.pass>publish", "publish.pass>landed"];
  for (const e of chain) assert.ok(edges.includes(e), e);
  assert.equal(edges.length, 92);
});

const nodeType = (id) => (yaml.split(/^ {2}- id: /m).find((b) => b.startsWith(`${id}\n`)) ?? "").match(/^ {4}type: (\S+)$/m)?.[1];

const forward = new Map();
for (const e of edges) {
  const [from, to] = e.split(">");
  const node = from.split(".")[0];
  if (nodeType(node) === "loop" && from.endsWith(".repeat")) continue;
  forward.set(node, [...(forward.get(node) ?? []), to]);
}

const cycleFrom = (id, state) => {
  if (state.get(id) === "open") return id;
  if (state.get(id) === "done") return null;
  state.set(id, "open");
  for (const to of forward.get(id) ?? []) {
    const hit = cycleFrom(to, state);
    if (hit) return hit;
  }
  state.set(id, "done");
  return null;
};

test("every cycle in afk-ticket.yaml passes a loop's repeat edge, the bound the engine requires", () => {
  for (const id of ids) {
    const hit = cycleFrom(id, new Map());
    assert.ok(!hit, `the cycle through "${hit}" does not pass a loop repeat edge — the engine drops the file`);
  }
});

test("every check node that calls the gate script names a mode the script serves", () => {
  const gate = readFileSync(join(ROOT, "vito/cezar/cezar-gate.sh"), "utf8");
  for (const m of yaml.matchAll(/cezar-gate\.sh (\w[\w-]*)/g)) assert.match(gate, new RegExp(`^  ${m[1]}\\)`, "m"), m[1]);
});

test("the gate script reads the coverage globs from afksync-suitecfg.mjs and holds none itself", () => {
  const gate = readFileSync(join(ROOT, "vito/cezar/cezar-gate.sh"), "utf8");
  const cfg = readFileSync(join(ROOT, "afk-run/src/afksync/afksync-captureglobs.mjs"), "utf8");
  assert.match(gate, /COVERAGE_CAPTURE_GLOBS/);
  assert.match(gate, /afksync\/afksync-suitecfg\.mjs/);
  assert.match(cfg, /export const COVERAGE_CAPTURE_GLOBS/);
  assert.doesNotMatch(gate, /\*\*\/\*\.test\.mjs/);
});

test("afk-ticket.yaml fetches the ticket to tmp/ticket.md before implement and both prompts read it", () => {
  for (const e of ["start.next>identity", "identity.pass>ticket", "ticket.pass>agentwork", "agentwork.pass>claim", "agentwork.fail>notagentwork", "claim.pass>alreadydone", "alreadydone.fail>tooldrift", "tooldrift.pass>basecheck", "tooldrift.fail>environment", "basecheck.pass>deps", "basecheck.fail>environment", "deps.pass>baseline", "ticket.fail>abandoned"]) assert.ok(edges.includes(e), `missing head edge ${e}`);
  assert.ok(ids.indexOf("ticket") < ids.indexOf("alreadydone") && ids.indexOf("alreadydone") < ids.indexOf("tooldrift") && ids.indexOf("tooldrift") < ids.indexOf("deps") && ids.indexOf("ticket") < ids.indexOf("implement"));
  const node = (id) => yaml.split(/^ {2}- id: /m).find((b) => b.startsWith(id + "\n"));
  assert.match(node("ticket"), /gh issue view "\$n"[^\n]*> tmp\/ticket\.md/);
  assert.match(node("ticket"), /refusing to run on nothing/);
  assert.match(node("ticket"), /no ticket number \(CEZ_GITHUB_NUMBER is unset and/);
  assert.match(node("ticket"), /the task goal is not #<n>, <n> or an issue URL/);
  assert.match(node("ticket"), /gh issue view failed:"; tail -n 40 tmp\/ticket\.err/);
  assert.doesNotMatch(node("ticket"), /npm ci/);
  assert.match(node("implement"), /tmp\/ticket\.md/);
  assert.match(node("review"), /tmp\/ticket\.md/);
});

test("every single-quoted scalar in afk-ticket.yaml closes only at its line end", () => {
  for (const [i, line] of yaml.split("\n").entries()) {
    const m = line.match(/^\s*(?:- )?[\w]+: '(.*)$/);
    if (!m) continue;
    const body = m[1].replace(/''/g, "");
    assert.equal(body.indexOf("'"), body.length - 1, `line ${i + 1}: a bare ' ends the string early`);
  }
});

test("no plain scalar in afk-ticket.yaml holds a colon-space, which fails the parse and hides the workflow", () => {
  for (const [i, line] of yaml.split("\n").entries()) {
    const m = line.match(/^\s*(?:- )?[\w]+: ([^'"|>{\[#\s].*)$/);
    if (m) assert.ok(!m[1].includes(": "), `line ${i + 1}: a colon-space inside a plain scalar`);
  }
});

const nodeBlock = (id) => yaml.split(/^ {2}- id: /m).find((b) => b.startsWith(id + "\n"));
const ticketCommand = () => nodeBlock("ticket").match(/^ {4}command: '(.*)'$/m)[1].replace(/''/g, "'");

function runTicket({ number, goal }) {
  const base = mkdtempSync(join(tmpdir(), "ticket-"));
  const wt = join(base, "x", "wt");
  mkdirSync(wt, { recursive: true });
  mkdirSync(join(base, "runs"));
  mkdirSync(join(base, "bin"));
  writeFileSync(join(base, "runs", "r1.handoff.md"), `# Handoff\n\n## Goal\n\n${goal}\n\n## Steps\n`);
  writeFileSync(join(base, "bin", "gh"), '#!/bin/sh\necho "ticket text for $3"\n');
  chmodSync(join(base, "bin", "gh"), 0o755);
  const env = { PATH: `${join(base, "bin")}:${process.env.PATH}`, CEZ_WORKTREE: wt, CEZ_RUN_ID: "r1" };
  if (number) env.CEZ_GITHUB_NUMBER = number;
  const r = spawnSync("bash", ["-c", ticketCommand()], { cwd: wt, env, encoding: "utf8" });
  return { ...r, text: r.status === 0 ? readFileSync(join(wt, "tmp/ticket.md"), "utf8") : "" };
}

test("the ticket step resolves the number from CEZ_GITHUB_NUMBER first, then from the handoff goal", () => {
  assert.match(runTicket({ number: "7", goal: "#9" }).text, /ticket text for 7/);
  for (const goal of ["#1182", "1182", "https://github.com/o/r/issues/1182"]) assert.match(runTicket({ goal }).text, /ticket text for 1182/, goal);
});

test("the ticket step refuses with exit 2 when neither source yields a number", () => {
  const r = runTicket({ goal: "fix the gate" });
  assert.equal(r.status, 2);
  assert.match(r.stdout, /no ticket number/);
});

const agentworkCommand = () => nodeBlock("agentwork").match(/^ {4}command: '(.*)'$/m)[1].replace(/''/g, "'");

function runAgentWork(json) {
  const base = mkdtempSync(join(tmpdir(), "agentwork-"));
  const wt = join(base, "wt");
  mkdirSync(join(wt, "tmp"), { recursive: true });
  mkdirSync(join(base, "bin"));
  writeFileSync(join(wt, "tmp", "ticket.n"), "1786\n");
  const issue = join(base, "issue.json");
  writeFileSync(issue, JSON.stringify(json));
  writeFileSync(join(base, "bin", "gh"), `#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in --jq) filt="$2"; shift 2;; *) shift;; esac; done\njq -r "$filt" "$AGENTWORK_ISSUE"\n`);
  chmodSync(join(base, "bin", "gh"), 0o755);
  const env = { PATH: `${join(base, "bin")}:${process.env.PATH}`, AGENTWORK_ISSUE: issue };
  return spawnSync("bash", ["-c", agentworkCommand()], { cwd: wt, env, encoding: "utf8" });
}

test("the head check passes only an open ticket no human holds", () => {
  const open = { state: "OPEN", labels: [{ name: "ready-for-agent" }] };
  const human = { state: "OPEN", labels: [{ name: "ready-for-human" }] };
  assert.equal(runAgentWork(open).status, 0, "an open ticket with no human label is agent work");
  const r = runAgentWork(human);
  assert.equal(r.status, 1, "a ticket a human holds is refused, however it was dispatched");
  assert.match(r.stdout, /a human owns it, this dispatch is stale/);
});

test("the head check refuses a closed ticket and never guesses on an unreadable one", () => {
  const closed = runAgentWork({ state: "CLOSED", labels: [{ name: "ready-for-agent" }] });
  assert.equal(closed.status, 1);
  assert.match(closed.stdout, /is closed, nothing to do here/);
  for (const json of [{ labels: [] }, { state: null, labels: [] }]) {
    const r = runAgentWork(json);
    assert.equal(r.status, 1, `refusing to guess: ${JSON.stringify(json)}`);
    assert.match(r.stdout, /refusing to guess/);
  }
});

test("afk-ticket.yaml sets a local committer identity first, touching no global config", () => {
  const node = nodeBlock("identity");
  assert.match(node, /git config --local user\.name/);
  assert.match(node, /git config --local user\.email/);
  assert.doesNotMatch(node, /--global|--system|credential|GIT_CONFIG/);
  const fix = mkdtempSync(join(tmpdir(), "ident-"));
  const home = mkdtempSync(join(tmpdir(), "ident-home-"));
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const sh = (c) => spawnSync("bash", ["-c", c], { cwd: fix, env, encoding: "utf8" });
  sh("git init -q");
  const cmd = node.match(/command: '(.*)'\n/)[1];
  assert.equal(sh(cmd).status, 0);
  const r = sh("git commit -q --allow-empty -m a && git commit -q --amend --no-edit --allow-empty && git log -1 --format=%ae");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cezar-agent@/);
});
