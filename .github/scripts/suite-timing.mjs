import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const timing = require("./suite-timing.cjs");

export const DEFAULT_TEST_TIMEOUT_MS = timing.DEFAULT_TEST_TIMEOUT_MS;
export const DEFAULT_PROGRESS_WINDOW_MS = timing.DEFAULT_PROGRESS_WINDOW_MS;
export const DEFAULT_CEILING_MS = timing.DEFAULT_CEILING_MS;
export const SOLO_GRACE_MS = timing.SOLO_GRACE_MS;
export const DEFAULT_DOMAIN_TIMEOUT_SECS = timing.DEFAULT_DOMAIN_TIMEOUT_SECS;
export const DEFAULT_DOMAIN_DRAIN_SECS = timing.DEFAULT_DOMAIN_DRAIN_SECS;
export const DEFAULT_PROGRESS_WINDOW_SECS = timing.DEFAULT_PROGRESS_WINDOW_SECS;
export const DEFAULT_HARD_CEILING_SECS = timing.DEFAULT_HARD_CEILING_SECS;
export const STALL_NUMERATOR = timing.STALL_NUMERATOR;
export const STALL_DENOMINATOR = timing.STALL_DENOMINATOR;
export const stallPointMs = timing.stallPointMs;
export const soloBudgetMs = timing.soloBudgetMs;
