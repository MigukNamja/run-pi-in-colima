import assert from "node:assert/strict";

import { test } from "node:test";

import { banner, decorate, decorateSelect } from "./afklog-helpers.mjs";

const RUNLOG_MAP = { 186: "the per-run log carries the banners; afk.log stays silent", 169: "the queue report drift" };

const RUNLOG = [
  "--- Run started: 2026-10-22T21:10:13.482Z",
  "Sandcastle Run",
  "  Agent: pi",
  "  Branch strategy: merge-to-head",
  "",
  "Setting up sandbox...",
  "Setting up sandbox done (0.2s)",
  "Expanding shell expressions …",
  "",
  "Agent started",
  "AFK▶ #186 the per-run log carries the banners; afk.log stays silent",
  "Iteration 1/3",
  "I'll start by reading the issue and the launcher sources.",
  "",
  "The decorator is wired to a stream that only carries the startup pair, so",
  "the human log goes quiet between the header and the run-end report — the",
  "Iteration 1/3 heartbeat lands in the per-run log instead (mid-prose mention).",
  "",
  "AFK✔ #186 closed",
  "Iteration 2/3",
  "Picking the next issue from the queue…",
  "AFK⏸ #169 blocked",
  "Agent signaled completion after 2 iteration(s).",
  "",
  "--- Run completed: 2026-10-22T21:41:02.100Z",
].join("\n") + "\n";

function runlogBanners({ map = RUNLOG_MAP } = {}) {
  const pick = map && map[186]
    ? banner("▶ ISSUE #186 : " + map[186])
    : banner("▶ ISSUE #186 : the per-run log carries the banners; afk.log stays silent [title unresolved]");
  const close = map && map[186]
    ? banner("✓ ISSUE #186 : " + map[186])
    : banner("✓ ISSUE #186 : [title unresolved]");
  const blocked = map && map[169]
    ? banner("⏸ ISSUE #169 : " + map[169] + " — commented, skipped")
    : banner("⏸ ISSUE #169 : [title unresolved] — commented, skipped");
  return (
    pick +
    banner("▶ ITERATION 1/3") +
    close +
    banner("▶ ITERATION 2/3") +
    blocked +
    banner("■ QUEUE DRAINED — agent signaled completion after 2 iteration(s).")
  );
}

test("#186 select mode: a real per-run log yields EXACTLY the banners — every firehose line dropped", () => {
  assert.equal(decorateSelect(RUNLOG, { map: RUNLOG_MAP }), runlogBanners(),
    "headers, sandbox setup, prose paragraphs, near-miss heartbeats and the run-completed line must never reach the human log from the tail");
});

test("#186 select mode without a map (gh hiccup): the fallback still renders concise banners, never prose", () => {
  assert.equal(decorateSelect(RUNLOG), runlogBanners({ map: null }),
    "the truncated pick title + [title unresolved]; the close/blocked banners carry the note alone");
});

test("#186 select mode drops the startup pair too — the pointer rewrite is child-stream-only", () => {
  const input = "[Agent] Started on branch sandcastle/20261022-085941-3faad7\n  tail -f .sandcastle/logs/main-sandcastle-20261022-085941-3faad7.log\nIteration 1/3\n";
  assert.equal(decorateSelect(input), banner("▶ ITERATION 1/3"));
});

test("#186 select mode: near-miss markers and malformed tokens are dropped, not invented into banners", () => {
  const input = [
    "AFK▶ not-a-number",
    "AFK✔ #x closed",
    "the agent discussed AFK⏸ #3 blocked mid-sentence",
    "Iteration 1/20 of the tutorial",
    "Setting up sandbox done (0.2s)",
    "Agent started",
  ].join("\n") + "\n";
  assert.equal(decorateSelect(input), "", "unknown/near-miss lines never become output in select mode");
});

test("#186 select mode: an empty-shape log emits nothing (degraded, never noisy)", () => {
  assert.equal(decorateSelect("--- Run started: x\nSandcastle Run\nprose\n"), "");
});

test("#186 select mode keeps the #179 style: banners, no ANSI, even from the firehose", () => {
  const out = decorateSelect(RUNLOG, { map: RUNLOG_MAP });
  assert.doesNotMatch(out, /\x1b/);
  assert.match(out, /^\n━{55}\n▶ ISSUE/m, "the banner grammar is the pass-through mode's grammar");
});

test("#186 default mode is untouched by the select-mode addition (byte-identical contract survives)", () => {
  const input = [
    "--- Run started: 2026-10-22T21:10:13.482Z",
    "Setting up sandbox done (0.2s)",
    "Iteration 1/3",
    "prose paragraph",
  ].join("\n") + "\n";
  const expected = "--- Run started: 2026-10-22T21:10:13.482Z\n" +
    "Setting up sandbox done (0.2s)\n" +
    banner("▶ ITERATION 1/3") +
    "prose paragraph\n";
  assert.equal(decorate(input), expected);
});
