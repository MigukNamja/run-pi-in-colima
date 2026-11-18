/**
 * Seam: .github/scripts/test/noegress-allowlist.test.mjs — the env allowlist as data (#615): a key the
 * plan does not name never crosses and one it names does, the dropped line names keys
 * only and is bounded, the forwarded set carries each key's one-line reason, and every
 * wrapping driver announces what it dropped exactly once.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { wrapArgv, bannerLine, droppedKeysLine, FORWARDED_ENV } from "../../../.github/scripts/egress-deny.mjs";

const ALLOWLIST_PLAN = {
  mode: "docker",
  mechanism: "docker",
  image: "sandcastle:run-pi-in-colima-afk",
  root: "/Users/host/repo",
  cwd: "/Users/host/repo",
  aliasMount: true,
  workdir: "/home/agent/workspace",
  extraMount: null,
  shadows: [],
  containerName: "sandcastle-egress-9-ab",
  containerPlatform: "linux-arm64",
  probe: {},
};

test("#615: the container env is an explicit allowlist — a key it does not name never crosses, one it names does, and the dropped line names keys only", () => {
  const env = {
    NODE_OPTIONS: "--require /Users/host/repo/.github/scripts/suite-guard.mjs",
    VERIFY_LOG: "/Users/host/repo/.sandcastle/logs/gate-x/verify-local.log",
    LD_PRELOAD: "/Users/host/lib/interpose.dylib",
    NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
    NODE_PATH: "/Users/host/node_modules",
    GH_TOKEN: "sekret-token-value",
    TERM: "xterm-256color",
  };
  const argv = wrapArgv(["node", "--test", "a.test.mjs"], ALLOWLIST_PLAN, env);
  const envFlags = argv.filter((a, i) => i > 0 && argv[i - 1] === "-e");
  const flags = argv.join(" ");
  for (const absent of ["LD_PRELOAD", "NPM_CONFIG_REGISTRY", "NODE_PATH", "interpose", "registry\\.npmjs", "sekret-token-value", "xterm-256color"]) {
    assert.doesNotMatch(flags, new RegExp(absent), `${absent} must not reach the container argv`);
  }
  assert.ok(envFlags.includes("NODE_OPTIONS=--require /Users/host/repo/.github/scripts/suite-guard.mjs"), "a key the allowlist names crosses with its value");
  assert.ok(envFlags.includes("VERIFY_LOG=/Users/host/repo/.sandcastle/logs/gate-x/verify-local.log"), "the gate's TAP log path crosses — it names a file under the mounted main tree");
  assert.equal(
    droppedKeysLine(ALLOWLIST_PLAN, env),
    "egress-deny: dropped 5 host-only keys: GH_TOKEN, LD_PRELOAD, NODE_PATH, NPM_CONFIG_REGISTRY, TERM",
    "the dropped line names exactly the keys that did not cross — sorted, keys only, never values",
  );
});

test("#615: the dropped line is one bounded line — beyond the named cap the rest are counted, never listed", () => {
  const env = {};
  for (let i = 0; i < 30; i++) env[`SOME_VAR_${i}`] = `/host/value/${i}`;
  const line = droppedKeysLine(ALLOWLIST_PLAN, env);
  const m = line.match(/^egress-deny: dropped 30 host-only keys: (.+), \+(\d+) more$/);
  assert.ok(m, `the line stays single-line with a counted tail: ${line}`);
  const named = m[1].split(", ");
  assert.ok(named.length < 30, "the named list is capped below the dropped count");
  assert.equal(Number(m[2]), 30 - named.length, "the tail counts exactly the unnamed rest");
  assert.ok(!named.includes("SOME_VAR_29"), "a key beyond the cap is counted, not named");
  for (const name of named) assert.ok(env[name] !== undefined, "only keys the run actually saw are named");
});

test("#615: the forwarded set is named data — exactly the keys the rungs need, each with its one-line reason; no wrap, no dropped line", () => {
  assert.deepEqual(FORWARDED_ENV.map((e) => e.key), ["NODE_OPTIONS", "VERIFY_LOG", "ESBUILD_BINARY_PATH", "NODE_V8_COVERAGE"]);
  for (const entry of FORWARDED_ENV) {
    assert.match(entry.because, /\S/, `${entry.key} carries its reason as data, not as a comment`);
    assert.ok(!entry.because.includes("\n"), `${entry.key}'s reason is one line`);
  }
  assert.equal(droppedKeysLine({ mode: "unshare", mechanism: "unshare", probe: {} }, { LD_PRELOAD: "/x" }), null, "the unshare rung carries the environment — nothing is dropped");
  assert.equal(droppedKeysLine({ mode: "none", mechanism: null, probe: {} }, { LD_PRELOAD: "/x" }), null, "no wrap — no dropped line");
});

test("#615: every wrapping driver announces what it dropped once — the exec path between the banner and the canary stop, the two suite drivers with the deny state", () => {
  const src = readFileSync(".github/scripts/egresslib/exec.mjs", "utf8");
  const body = src.slice(src.indexOf("function execMain"), src.indexOf("function planMain"));
  const bannerAt = body.indexOf("bannerLine(plan)");
  const droppedAt = body.indexOf("droppedKeysLine(plan)");
  const stopAt = body.indexOf("execCanaryStop(plan, argv, deps)");
  assert.ok(droppedAt !== -1, "the exec path computes the dropped line");
  assert.ok(bannerAt !== -1 && droppedAt > bannerAt && stopAt !== -1 && droppedAt < stopAt, "the dropped line rides the banner, before a canary refusal can end the run");
  assert.match(readFileSync("scripts/test-parallel.mjs", "utf8"), /droppedKeysLine\(denyMemo\)/, "the test phase announces what its docker wrap dropped");
  assert.match(readFileSync(".github/scripts/domainslib/child.mjs", "utf8"), /droppedKeysLine\(denyMemo\)/, "the verify suite step announces what its docker wrap dropped");
});

