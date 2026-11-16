/**
 * Seam: the repowise health ratchet is one policy with one executor — the local
 * mirror's health step (the AFK boundary routes through it via `--only health`,
 * ADR-0042; since #682 it also carries the touched-file floor, ADR-0056). The
 * threshold flags live in the mirror's step and in the pre-push hook, which runs
 * the ratchet directly (advisory about environment only, advisory that the floor
 * does not ride it); package.json's `quality` script is the human's one-liner and
 * the CI workflow definition (inert: Actions is usage-blocked, see ADR-0033)
 * delegates to the mirror instead of restating the argv. This suite holds them to
 * the pinned version and the delegation shape so they cannot drift apart, and
 * pins the properties the hook's skip path promises.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const WORKFLOW = join(ROOT, ".github", "workflows", "quality-gate.yml");
const HOOK = join(ROOT, ".githooks", "pre-push");
const PACKAGE = join(ROOT, "package.json");
const MIRROR = join(ROOT, ".github", "scripts", "verify-local.sh");
const MIRROR_STEPS = join(ROOT, ".github", "scripts", "verifylocallib", "steps.sh");
const MIRROR_HINTS = join(ROOT, ".github", "scripts", "verifylocallib", "hints.sh");
const BOUNDARY = join(ROOT, "afk-run", "src", "afksync.mjs");

const read = (path) => readFileSync(path, "utf8");
const FLAGS = ["--fail-on worsened", "--fail-at high"];

test("#682: the invocations carry the same threshold, and CI delegates to the mirror instead of restating it", () => {
  const workflow = read(WORKFLOW);
  const hook = read(HOOK);
  const script = JSON.parse(read(PACKAGE)).scripts.quality;
  assert.ok(script, "package.json must carry a `quality` script");
  for (const [where, text] of [
    [".githooks/pre-push", hook],
    ["package.json quality", script],
  ]) {
    for (const flag of FLAGS) {
      assert.ok(text.includes(flag.split(" ")[1]) && text.includes(flag.split(" ")[0]), `${where} must carry ${flag}`);
    }
  }
  assert.ok(!/--fail-on/.test(workflow), "quality-gate.yml must not restate the threshold — the flags live in the mirror's health step, so CI and the local gate cannot drift");
  assert.match(workflow, /bash \.github\/scripts\/verify-local\.sh --only health --strict/, "CI runs the mirror's health step strict — one executor for the ratchet and the touched-file floor");
  assert.match(workflow, /VERIFY_BASE:\s*\$\{\{ steps\.range\.outputs\.base \}\}/, "CI hands the resolved range's base to the mirror");
  assert.match(workflow, /VERIFY_HEAD: HEAD/, "and its head is the checked-out push");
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
  assert.match(workflow, /verify-local\.sh --only health --strict/, "CI's verdict is the mirror's verdict — the GitHub-annotation format was dropped with the delegation (#682), the findings land in the run log");
});

test("a skipped local gate is never silent, and a red one blocks", () => {
  const hook = read(HOOK);
  assert.ok(hook.startsWith("#!/usr/bin/env bash"), "the hook is a bash script");
  assert.ok(statSync(HOOK).mode & 0o111, "the hook must be executable or git never runs it");
  const skips = hook.match(/skip "([^"]+)"/g) ?? [];
  assert.ok(skips.length >= 4, "every early exit goes through skip(), which names the reason");
  assert.ok(
    /shape debt stays unratcheted until this tool is installed/.test(hook),
    "every advisory skip must say what goes unchecked — an unannounced pass is the #139 failure mode",
  );
  assert.match(hook, /exit 1/, "a failing gate must block the push");
  assert.ok(
    !/SKIP_GATE|REPOWISE_GATE|skip.*force/i.test(hook.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n")),
    "the hook carries no bypass switch",
  );
});

test("#416: the health ratchet is the advisory step, never the block — the four blocking gates precede it", () => {
  const hook = read(HOOK);
  const gate = hook.indexOf("pre-push: gating");
  const ratchet = hook.indexOf("repowise-gate: ratcheting");
  assert.ok(gate > 0 && ratchet > gate, "comments/secrets/complexity run before the shape ratchet");
  assert.match(hook, /--strict/, "the blocking gates refuse a run whose tool is missing");
});

test("#525: the local mirror's health step carries the ADR-0032 flags and the pinned version in its skip hint, and the AFK boundary routes through it", () => {
  const mirror = read(MIRROR_STEPS);
  const hints = read(MIRROR_HINTS);
  const workflow = read(WORKFLOW);
  const pin = workflow.match(/REPOWISE_VERSION:\s*"([0-9]+\.[0-9]+\.[0-9]+)"/)[1];
  for (const flag of FLAGS) {
    assert.ok(mirror.includes(flag), `verify-local's health step must carry ${flag} — it is the AFK boundary's executor, and a weaker threshold there would be a bypass`);
  }
  assert.ok(
    hints.includes(`repowise==${pin}`),
    `the mirror's skip hint must name the CI pin (${pin}) — a skip that installs a different repowise would ratchet against a different policy`,
  );
  const boundary = read(BOUNDARY);
  assert.match(
    boundary,
    /\["bash", "\.github\/scripts\/verify-local\.sh", "--only", "health", "--strict"\]/,
    "the boundary's default gate routes through the mirror's health step, strict — the flags live in exactly one place, and a did-not-run gate outcome refuses rather than relays (#543, ADR-0047)",
  );
  assert.doesNotMatch(boundary, /--fail-on|fail-at/, "the boundary module must not restate the threshold policy");
  assert.match(boundary, /VERIFY_HEAD/, "the boundary pins VERIFY_HEAD so the mirror judges the staging branch, not the host HEAD");
});
