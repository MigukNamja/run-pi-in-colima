import { suiteTestTimeoutMs } from "../../.github/scripts/suite-guard.mjs";

export const BACKSTOP_MARGIN_MS = 5000;
export const BACKSTOP_FLOOR_MS = 1000;

export function spawnBackstopMs(env = process.env) {
  return Math.max(BACKSTOP_FLOOR_MS, suiteTestTimeoutMs(env) - BACKSTOP_MARGIN_MS);
}
