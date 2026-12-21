import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as timing from "../suite-timing.mjs";
import { DEFAULT_TEST_TIMEOUT_MS, suiteTestTimeoutMs } from "../suite-guard.mjs";
import { DEFAULT_CEILING_MS, DEFAULT_PROGRESS_WINDOW_MS, shardWatchLimits } from "../suite-shardwatch.mjs";
import { domainDrainSecs, domainHardCeilingSecs, domainProgressWindowSecs, domainTimeoutSecs } from "../domainslib/runone.mjs";

const require = createRequire(import.meta.url);

test("the timing owner derives the relations the shard pipeline relies on", () => {
  assert.ok(
    timing.DEFAULT_PROGRESS_WINDOW_MS > timing.DEFAULT_TEST_TIMEOUT_MS,
    `the silence window (${timing.DEFAULT_PROGRESS_WINDOW_MS}ms) must outlast the per-test deadline (${timing.DEFAULT_TEST_TIMEOUT_MS}ms): at equal values the watchdog kills a shard in the same instant node would report testTimeoutFailure, so a hung test arrives as an opaque kill instead of a named failure`,
  );
  assert.ok(
    timing.DEFAULT_CEILING_MS > timing.DEFAULT_PROGRESS_WINDOW_MS,
    `the wall-clock ceiling (${timing.DEFAULT_CEILING_MS}ms) must sit beyond the silence window (${timing.DEFAULT_PROGRESS_WINDOW_MS}ms): a ceiling inside the window kills a shard that was merely quiet, before the silence rule ever fires`,
  );
  assert.ok(
    timing.soloBudgetMs(timing.DEFAULT_TEST_TIMEOUT_MS) > timing.DEFAULT_TEST_TIMEOUT_MS,
    `the solo re-run budget (${timing.soloBudgetMs(timing.DEFAULT_TEST_TIMEOUT_MS)}ms) must sit beyond the deadline (${timing.DEFAULT_TEST_TIMEOUT_MS}ms): node's own --test-timeout has to fire first, or a slow file is killed by the bound and comes back a hard failure instead of the named timeout`,
  );
  assert.ok(
    timing.stallPointMs(timing.DEFAULT_TEST_TIMEOUT_MS) < timing.DEFAULT_TEST_TIMEOUT_MS,
    `the stall point (${timing.stallPointMs(timing.DEFAULT_TEST_TIMEOUT_MS)}ms) must land before the deadline (${timing.DEFAULT_TEST_TIMEOUT_MS}ms): a point at or past the deadline dumps after the kill, and the hung run leaves no process tree`,
  );
  assert.equal(timing.DEFAULT_PROGRESS_WINDOW_SECS * 1000, timing.DEFAULT_PROGRESS_WINDOW_MS, `the seconds bridge of the shard window must be the same number of milliseconds, or the two watchdogs run different contracts`);
  assert.equal(timing.DEFAULT_HARD_CEILING_SECS * 1000, timing.DEFAULT_CEILING_MS, `the seconds bridge of the ceiling must be the same number of milliseconds, or the domain ladder and the shard killer disagree on when the run dies`);
});

test("every seam resolves its knobs to the owner's values", () => {
  assert.equal(DEFAULT_TEST_TIMEOUT_MS, timing.DEFAULT_TEST_TIMEOUT_MS);
  assert.equal(suiteTestTimeoutMs({}), timing.DEFAULT_TEST_TIMEOUT_MS);
  assert.equal(DEFAULT_PROGRESS_WINDOW_MS, timing.DEFAULT_PROGRESS_WINDOW_MS);
  assert.equal(DEFAULT_CEILING_MS, timing.DEFAULT_CEILING_MS);
  assert.deepEqual(shardWatchLimits({}), { windowMs: timing.DEFAULT_PROGRESS_WINDOW_MS, ceilingMs: timing.DEFAULT_CEILING_MS });
  assert.equal(domainTimeoutSecs({}), timing.DEFAULT_DOMAIN_TIMEOUT_SECS);
  assert.equal(domainDrainSecs({}), timing.DEFAULT_DOMAIN_DRAIN_SECS);
  assert.equal(domainProgressWindowSecs({}), timing.DEFAULT_PROGRESS_WINDOW_SECS);
  assert.equal(domainHardCeilingSecs({}), timing.DEFAULT_HARD_CEILING_SECS);
  const cjs = require("../suite-timing.cjs");
  assert.equal(cjs.DEFAULT_TEST_TIMEOUT_MS, timing.DEFAULT_TEST_TIMEOUT_MS, `the CJS path the --require preloads load must answer the same numbers as the ESM path, or the dumper stalls against a deadline the suite is not running under`);
});

test("no consumer restates a timing constant", () => {
  const consumers = ["../suite-guard.mjs", "../suite-shardwatch.mjs", "../suite-solo.mjs", "../suite-stalldump.cjs", "../domainslib/runone.mjs"];
  const banned = /(?<!\/ )\b(?:300000|360000|3600000|60000|900|360|3600|10)\b/g;
  for (const file of consumers) {
    const source = readFileSync(resolve(import.meta.dirname, file), "utf8");
    const hits = source.match(banned) || [];
    assert.deepEqual(
      hits,
      [],
      `${file} restates the timing literal ${hits.join(", ")}; the owner .github/scripts/suite-timing.cjs owns every number and the consumers import it, so a change to one copy can never again be invisible to the others`,
    );
  }
  const dumper = readFileSync(resolve(import.meta.dirname, "..", "suite-stalldump.cjs"), "utf8");
  assert.match(dumper, /require\("\.\/suite-timing\.cjs"\)/, `suite-stalldump.cjs must read the deadline and the stall fraction from the timing owner through require, the one mechanism a dependency-free --require preload has`);
});
