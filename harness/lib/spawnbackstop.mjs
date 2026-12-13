import assert from "node:assert/strict";
import { suiteTestTimeoutMs } from "../../.github/scripts/suite-guard.mjs";

export const BACKSTOP_MARGIN_MS = 5000;
export const BACKSTOP_FLOOR_MS = 1000;

export function spawnBackstopMs(env = process.env) {
  const suiteMs = suiteTestTimeoutMs(env);
  assert(Number.isInteger(suiteMs) && suiteMs > 0, `spawnBackstopMs counted its deadline down from a suite timeout of ${JSON.stringify(suiteMs)} milliseconds, and every spawned step is killed on that number less the margin — a suite that reports no positive timeout leaves the backstop nothing to count from and every step dies on the floor`);
  const ms = Math.max(BACKSTOP_FLOOR_MS, suiteMs - BACKSTOP_MARGIN_MS);
  assert(ms <= suiteMs, `spawnBackstopMs handed the steps a backstop of ${JSON.stringify(ms)} milliseconds against a suite timeout of ${JSON.stringify(suiteMs)}, and the backstop has to fire before the runner kills the test — a backstop at or past the suite's own deadline prints nothing, because the test is already dead by the time it would`);
  return ms;
}