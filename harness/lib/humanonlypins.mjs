import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SET = resolve(import.meta.dirname, "..", "..", ".github", "scripts", "human-only-paths.json");

function declared(suffix) {
  assert(typeof suffix === "string" && suffix.length > 0, `declared looked ${JSON.stringify(suffix)} up in ${JSON.stringify(SET)}, and the lookup is an endsWith on every path the file declares — a value that is not the tail of a real path matches nothing and this module throws at import time, taking every import with it`);
  const hit = JSON.parse(readFileSync(SET, "utf8")).paths.map((e) => e.path).find((p) => p.endsWith(suffix));
  if (!hit) throw new Error(`human-only-paths.json declares no ${suffix}`);
  assert(hit.endsWith(".test.mjs"), `declared resolved ${JSON.stringify(suffix)} to the human-only pin ${JSON.stringify(hit)}, and every entry in ${JSON.stringify(SET)} guards a suite — a pin that names no suite would hand a session a file it must not touch and a suite that never runs`);
  return hit;
}

export const GOLDEN_PIN = declared("/templategolden.test.mjs");
export const REPOWISE_PIN = declared("/repowisepin.test.mjs");
export const pinRegex = (p) => {
  assert(typeof p === "string" && p.length > 0, `pinRegex compiled ${JSON.stringify(p)} into the pattern a human-only path is matched with, and an empty pattern matches every string — every path in the tree would read as human-only and no session could edit a single file`);
  const source = p.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const re = new RegExp(source);
  assert(!re.test(p.replace(/\./g, "#")), `pinRegex compiled ${JSON.stringify(p)} into ${JSON.stringify(source)} and still matched ${JSON.stringify(p.replace(/\./g, "#"))}, a path no pin names — an unescaped character here would let a sibling path through the human-only guard`);
  return re;
};
