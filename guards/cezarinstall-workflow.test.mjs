import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { ROOT } from "./cezarinstall-fixture.mjs";

const yaml = readFileSync(join(ROOT, "vito/cezar/afk-ticket.yaml"), "utf8");
const ids = [...yaml.matchAll(/^ {2}- id: (\w+)$/gm)].map((m) => m[1]);
const edges = [...yaml.matchAll(/^ {2}- \{ from: (\w+)\.(\w+), to: (\w+) \}$/gm)].map((m) => `${m[1]}.${m[2]}>${m[3]}`);

const IDS = ["start", "deps", "baseline", "implement", "iterations", "scopedfix", "retries", "review", "committed", "scoped", "repairs", "ownership", "shape", "wholetree", "covcapture", "covscore", "freeids", "fix", "fixiters", "landed", "abandoned"];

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
  assert.equal(edges.length, 39);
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

const FORK = process.env.CEZAR_FORK_DIST;
const dist = FORK && join(FORK, "workflows/graph.js");

test("afk-ticket.yaml parses with the Cezar fork's graph schema", { skip: !(dist && existsSync(dist)) && "CEZAR_FORK_DIST is not set to a built fork" }, async () => {
  const { workflowGraphFileSchema, graphIssues } = await import(pathToFileURL(dist).href);
  const { parse } = await import(pathToFileURL(createRequire(dist).resolve("yaml")).href);
  const graph = workflowGraphFileSchema.parse(parse(yaml));
  assert.deepEqual(graphIssues(graph), []);
});
