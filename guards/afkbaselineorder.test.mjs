import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const yaml = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");

export function edgesOf(text) {
  return [...text.matchAll(/^\s*- \{ from: (\S+), to: (\S+) \}/gm)].map((m) => ({ from: m[1], to: m[2] }));
}

export function concurrencyFindings(text) {
  const edges = edgesOf(text);
  const out = [];
  const seen = new Set();
  for (const e of edges) {
    if (seen.has(e.from)) out.push(`port ${e.from} fans out to more than one node`);
    seen.add(e.from);
  }
  const intoBaseline = edges.filter((e) => e.to === "baseline");
  if (intoBaseline.length !== 1) out.push(`baseline has ${intoBaseline.length} inbound edges, expected 1`);
  const intoImplement = edges.filter((e) => e.to === "implement" && e.from.startsWith("baseline."));
  if (intoImplement.length !== 1) out.push("implement does not follow baseline.pass");
  const first = edges.filter((e) => e.to === "implement").map((e) => e.from);
  if (first[0] !== "baseline.pass") out.push(`the first edge into implement is ${first[0]}, expected baseline.pass`);
  return out;
}

test("the current workflow runs the baseline to completion before the implement step", () => {
  assert.deepEqual(concurrencyFindings(yaml), []);
});

test("a workflow that starts the baseline alongside the implement agent is refused", () => {
  const parallel = yaml.replace("  - { from: deps.pass, to: baseline }", "  - { from: deps.pass, to: baseline }\n  - { from: deps.pass, to: implement }");
  assert.notDeepEqual(concurrencyFindings(parallel), []);
  assert.match(concurrencyFindings(parallel).join("\n"), /fans out/);
});

test("a workflow that lets the implement agent start without the baseline is refused", () => {
  const skipped = yaml.replace("  - { from: baseline.pass, to: implement }", "  - { from: deps.skip, to: implement }");
  assert.notDeepEqual(concurrencyFindings(skipped), []);
});
