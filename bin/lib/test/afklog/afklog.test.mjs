import assert from "node:assert/strict";

import { test } from "node:test";

import { banner, decorate } from "./afklog-helpers.mjs";

test("#179 heartbeat: the runner's bare Iteration line becomes the deterministic banner", () => {
  assert.equal(decorate("Iteration 3/20\n"), banner("▶ ITERATION 3/20"));
});

test("#179 end-of-run: the runner's completion-signal line becomes QUEUE DRAINED", () => {
  assert.equal(
    decorate("Agent signaled completion after 3 iteration(s).\n"),
    banner("■ QUEUE DRAINED — agent signaled completion after 3 iteration(s)."),
  );
});

test("#179 pass-through: unknown lines are byte-identical, even near-misses", () => {
  const lines = [
    "==> AFK run starting (image: sandcastle:x): npx tsx .sandcastle/main.mts",
    "  gh issue list --state open --label ready-for-agent … → ~39230 tokens",
    "Issue #167 is the lowest-numbered ready issue with no preconditions.",
    "the agent discussed Iteration 1/20 in prose mid-sentence",
    "Iteration 1/20 of the tutorial",
    "AFK▶ not-a-number",
    "",
  ];
  assert.equal(decorate(lines.join("\n") + "\n"), lines.join("\n") + "\n");
});

test("#179 mixed stream: banners are INSERTED around known lines; everything else untouched", () => {
  const input = [
    "==> AFK run starting",
    "Iteration 1/20",
    "  gh issue list … → ~39230 tokens",
    "AFK▶ #167 make the log readable",
    "…prose…",
    "AFK✔ #167 closed",
    "Iteration 2/20",
    "Agent signaled completion after 2 iteration(s).",
  ];
  const expected =
    "==> AFK run starting\n" +
    banner("▶ ITERATION 1/20") +
    "  gh issue list … → ~39230 tokens\n" +
    banner("iteration 1/20\n▶ ISSUE #167 : make the log readable [title unresolved]") +
    "…prose…\n" +
    banner("✓ ISSUE #167 : [title unresolved]") +
    banner("▶ ITERATION 2/20") +
    banner("■ QUEUE DRAINED — agent signaled completion after 2 iteration(s).");
  assert.equal(decorate(input.join("\n") + "\n"), expected);
});

test("#179 style: no ANSI escapes anywhere in the decorated output", () => {
  const out = decorate("Iteration 1/20\nAFK▶ #1 x\nAFK✔ #1 closed\nAFK⏸ #2 blocked\nAFK✘ #3 failed\nplain\n");
  assert.doesNotMatch(out, /\x1b/, "no escape sequences — tail, less, and editors read this file");
});
