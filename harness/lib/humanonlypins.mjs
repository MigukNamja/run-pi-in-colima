import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SET = resolve(import.meta.dirname, "..", "..", ".github", "scripts", "human-only-paths.json");

function declared(suffix) {
  const hit = JSON.parse(readFileSync(SET, "utf8")).paths.map((e) => e.path).find((p) => p.endsWith(suffix));
  if (!hit) throw new Error(`human-only-paths.json declares no ${suffix}`);
  return hit;
}

export const GOLDEN_PIN = declared("/templategolden.test.mjs");
export const REPOWISE_PIN = declared("/repowisepin.test.mjs");
export const pinRegex = (p) => new RegExp(p.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"));
