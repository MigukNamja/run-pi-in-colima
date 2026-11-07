/**
 * Seam: the repowise health ratchet is one policy expressed in three files —
 * the CI workflow (the floor), the pre-push hook (local feedback) and
 * package.json's `quality` script (the human's one-liner). This suite holds
 * the three to the same flags and the same pinned version so they cannot
 * drift apart, and pins the properties the hook's skip path promises.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const WORKFLOW = join(ROOT, ".github", "workflows", "quality-gate.yml");
const HOOK = join(ROOT, ".githooks", "pre-push");
const PACKAGE = join(ROOT, "package.json");

const read = (path) => readFileSync(path, "utf8");
const FLAGS = ["--fail-on worsened", "--fail-at high"];

test("all three invocations carry the same threshold", () => {
  const workflow = read(WORKFLOW);
  const hook = read(HOOK);
  const script = JSON.parse(read(PACKAGE)).scripts.quality;
  assert.ok(script, "package.json must carry a `quality` script");
  for (const [where, text] of [
    ["quality-gate.yml", workflow],
    [".githooks/pre-push", hook],
    ["package.json quality", script],
  ]) {
    for (const flag of FLAGS) {
      assert.ok(text.includes(flag.split(" ")[1]) && text.includes(flag.split(" ")[0]), `${where} must carry ${flag}`);
    }
  }
});

test("the repowise version is pinned once in CI and once in the hook's install hint, and they agree", () => {
  const workflow = read(WORKFLOW);
  const hook = read(HOOK);
  const pin = workflow.match(/REPOWISE_VERSION:\s*"([0-9]+\.[0-9]+\.[0-9]+)"/);
  assert.ok(pin, "the workflow must pin REPOWISE_VERSION at workflow scope");
  const versions = workflow.match(new RegExp(pin[1].replaceAll(".", "\\."), "g")) ?? [];
  assert.equal(versions.length, 1, "the version literal must live only in REPOWISE_VERSION");
  assert.ok(
    workflow.includes('"repowise==$REPOWISE_VERSION"'),
    "the install step must read the pin rather than repeat the literal",
  );
  assert.ok(
    hook.includes(`repowise==${pin[1]}`),
    `the hook's install hint must name the CI pin (${pin[1]})`,
  );
});

test("CI installs the pinned tool and gates pull requests and pushes", () => {
  const workflow = read(WORKFLOW);
  assert.match(workflow, /^on:\n  pull_request:/m, "pull requests are the primary gate");
  assert.match(workflow, /python -m pip install[^\n]*"repowise==\$REPOWISE_VERSION"/, "the pinned install must be the only way repowise enters CI");
  assert.ok(workflow.includes("fetch-depth: 0"), "the base revision must be fetchable for the range comparison");
  assert.ok(workflow.includes("--format github"), "CI must emit annotations, not just a table");
});

test("a skipped local gate is never silent, and a red one blocks", () => {
  const hook = read(HOOK);
  assert.ok(hook.startsWith("#!/usr/bin/env bash"), "the hook is a bash script");
  assert.ok(statSync(HOOK).mode & 0o111, "the hook must be executable or git never runs it");
  const skips = hook.match(/skip "([^"]+)"/g) ?? [];
  assert.ok(skips.length >= 4, "every early exit goes through skip(), which names the reason");
  assert.ok(
    /CI still enforces the ratchet/.test(hook),
    "every skip path must say that CI still enforces the gate — an unannounced pass is the #139 failure mode",
  );
  assert.match(hook, /exit 1/, "a failing gate must block the push");
  assert.ok(!/REPOWISE_GATE|--no-verify|skip.*force/i.test(hook), "the hook carries no bypass switch");
});
