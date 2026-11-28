import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./cezarinstall-fixture.mjs";

const yaml = readFileSync(join(ROOT, "vito/cezar/afk-ticket.yaml"), "utf8");
const ids = [...yaml.matchAll(/^ {2}- id: (\w+)$/gm)].map((m) => m[1]);
const edges = [...yaml.matchAll(/^ {2}- \{ from: (\w+)\.(\w+), to: (\w+) \}$/gm)].map((m) => `${m[1]}.${m[2]}>${m[3]}`);

const IDS = ["start", "ticket", "deps", "baseline", "implement", "iterations", "scopedfix", "retries", "review", "committed", "scoped", "repairs", "ownership", "shape", "wholetree", "covcapture", "covscore", "freeids", "fix", "fixiters", "landed", "abandoned"];

test("afk-ticket.yaml pins its node ids", () => {
  assert.deepEqual(ids, IDS);
});

test("afk-ticket.yaml pins its edges: every endpoint is a node and the gate chain is ordered", () => {
  for (const e of edges) {
    const [from, to] = e.split(">");
    assert.ok(ids.includes(from.split(".")[0]) && ids.includes(to), e);
  }
  assert.equal(new Set(edges).size, edges.length);
  const chain = ["scoped.pass>ownership", "ownership.pass>shape", "shape.pass>wholetree", "wholetree.pass>covcapture", "covcapture.pass>covscore", "covscore.pass>freeids", "freeids.pass>landed"];
  for (const e of chain) assert.ok(edges.includes(e), e);
  assert.equal(edges.length, 41);
});

test("every check node that calls the gate script names a mode the script serves", () => {
  const gate = readFileSync(join(ROOT, "vito/cezar/cezar-gate.sh"), "utf8");
  for (const m of yaml.matchAll(/cezar-gate\.sh (\w[\w-]*)/g)) assert.match(gate, new RegExp(`^  ${m[1]}\\)`, "m"), m[1]);
});

test("the gate script reads the coverage globs from afksync-suitecfg.mjs and holds none itself", () => {
  const gate = readFileSync(join(ROOT, "vito/cezar/cezar-gate.sh"), "utf8");
  const cfg = readFileSync(join(ROOT, "afk-run/src/afksync/afksync-suitecfg.mjs"), "utf8");
  assert.match(gate, /COVERAGE_CAPTURE_GLOBS/);
  assert.match(gate, /afksync\/afksync-suitecfg\.mjs/);
  assert.match(cfg, /export const COVERAGE_CAPTURE_GLOBS/);
  assert.doesNotMatch(gate, /\*\*\/\*\.test\.mjs/);
});

test("afk-ticket.yaml fetches the ticket to tmp/ticket.md before implement and both prompts read it", () => {
  assert.ok(ids.indexOf("ticket") < ids.indexOf("deps") && ids.indexOf("ticket") < ids.indexOf("implement"));
  assert.ok(edges.includes("start.next>ticket") && edges.includes("ticket.pass>deps") && edges.includes("deps.pass>baseline") && edges.includes("ticket.fail>abandoned"));
  const node = (id) => yaml.split(/^ {2}- id: /m).find((b) => b.startsWith(id + "\n"));
  assert.match(node("ticket"), /gh issue view "\$n"[^\n]*> tmp\/ticket\.md/);
  assert.match(node("ticket"), /refusing to run on nothing/);
  assert.match(node("ticket"), /no ticket number \(CEZ_GITHUB_NUMBER is unset\)/);
  assert.match(node("ticket"), /a goal typed as #<n> is not linked\); relaunch it from the issue in the GitHub tab of the cockpit/);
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
