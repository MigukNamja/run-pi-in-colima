"use strict";
const { strict: assert } = require("node:assert");

const DEFAULT_TEST_TIMEOUT_MS = 300000;
const DEFAULT_PROGRESS_WINDOW_MS = 360000;
const DEFAULT_CEILING_MS = 3600000;
const SOLO_GRACE_MS = 60000;
const DEFAULT_DOMAIN_TIMEOUT_MS = 900000;
const DEFAULT_DOMAIN_DRAIN_MS = 10000;
const STALL_NUMERATOR = 5;
const STALL_DENOMINATOR = 6;

const stallPointMs = (deadline) => {
  assert(Number.isInteger(deadline) && deadline > 0, `the ${deadline}ms deadline has no stall fraction; the stall threshold works from a positive whole deadline`);
  const ms = Math.round((deadline * STALL_NUMERATOR) / STALL_DENOMINATOR);
  assert(ms <= deadline, `a ${deadline}ms deadline stalls at ${ms}ms; the ${STALL_NUMERATOR}/${STALL_DENOMINATOR} point must land at or before the deadline, or the dump fires after the kill`);
  return ms;
};

const soloBudgetMs = (deadline) => {
  assert(Number.isInteger(deadline) && deadline > 0, `the ${deadline}ms deadline has no solo grace added to it; the re-run budget works from a positive whole deadline`);
  const budget = deadline + SOLO_GRACE_MS;
  assert(budget > deadline, `a ${deadline}ms deadline budgets its solo re-run at ${budget}ms; the grace must push the bound past node's own --test-timeout, or a merely slow file is killed by the bound instead of reporting the named timeout`);
  return budget;
};

const toSecs = (ms, knob) => {
  assert(Number.isInteger(ms) && ms > 0 && ms % 1000 === 0, `the ${knob} default converts from ${ms}ms; a default that is not a positive whole number of seconds would reach setTimeout as a fractional or non-positive delay`);
  const secs = ms / 1000;
  assert(Number.isInteger(secs) && secs > 0, `the ${knob} default converted to ${secs}s; a conversion that is not a positive whole number of seconds arms the ladder's timer with a delay that fires before the first tick`);
  return secs;
};

module.exports = {
  DEFAULT_TEST_TIMEOUT_MS,
  DEFAULT_PROGRESS_WINDOW_MS,
  DEFAULT_CEILING_MS,
  SOLO_GRACE_MS,
  DEFAULT_DOMAIN_TIMEOUT_SECS: toSecs(DEFAULT_DOMAIN_TIMEOUT_MS, "VERIFY_DOMAIN_TIMEOUT_SECS"),
  DEFAULT_DOMAIN_DRAIN_SECS: toSecs(DEFAULT_DOMAIN_DRAIN_MS, "VERIFY_DOMAIN_DRAIN_SECS"),
  DEFAULT_PROGRESS_WINDOW_SECS: toSecs(DEFAULT_PROGRESS_WINDOW_MS, "CEZAR_DOMAIN_PROGRESS_WINDOW_SECS"),
  DEFAULT_HARD_CEILING_SECS: toSecs(DEFAULT_CEILING_MS, "CEZAR_DOMAIN_HARD_CEILING_SECS"),
  STALL_NUMERATOR,
  STALL_DENOMINATOR,
  stallPointMs,
  soloBudgetMs,
};
