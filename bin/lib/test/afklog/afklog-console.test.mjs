import assert from "node:assert/strict";

import { test } from "node:test";

import { RULE, banner, decorate, decorateConsole } from "./afklog-helpers.mjs";

test("#263 console mode admits exactly the four signals' producer renders (both check glyphs), plus #601's launch-end baseline line and #602's probe line", () => {
  const input =
    banner("▶ ISSUE #186 : the console shows four signals") +
    banner("✓ ISSUE #186 : the console shows four signals") +
    banner("⏸ ISSUE #169 : [title unresolved] — commented, skipped") +
    banner("✘ ISSUE #42 : [title unresolved]") +
    "\n" + RULE + "\n✔ ISSUE #186 closed on merge — 1 commit synced to main · tracker state: closed · a1b2c3d #186: close the loop\n" + RULE + "\n\n" +
    "\n" + RULE + "\n■ RUN END — 1 issue touched: #186 · 1 commit synced to main\n" + RULE + "\n\n" +
    "==> The AFK run's end-of-run sync refused — this run's commits are safe on the staging branch (afk/staging).\n" +
    "==> The AFK run's sync is testing the merged tree before landing — afk/staging is ahead of main and the merge is not a fast-forward; dependency install + the suite run in a throwaway worktree, up to 600s each, output captured (silence here is expected).\n" +
    "==> The AFK run's automatic sync back onto main failed — your work is safe on the preserved branch.\n" +
    "==> AFK baseline: 1abe75a12345 · green · 213s\n" +
    "==> AFK baseline: 1abe75a12345 · red-suite · 240s · failed: vito/back-end\n" +
    "==> AFK probe: 1abe75a12345 · green · 412s\n" +
    "==> AFK probe: 1abe75a12345 · red · 88s · failed: suite\n" +
    "==> AFK candidate: 1abe75a12345 · container green · host green · 88s+240s · diagnostic\n" +
    "==> AFK candidate: 1abe75a12345 · container red · host not-run · 12s+0s · diagnostic · failed: suite (container-only)\n" +
    "==> AFK landings: 1 of tonight's 4 queued tickets declare a scope a human has to land — #101 tools/hook.sh\n" +
    "==> AFK landings: the night works them anyway; the exit files a ready-for-human merge-blocked bug whose repair step is the morning\n" +
    "AFK guard: final model turn errored (boom) — exiting 1 after the sync (see #17/#18).\n" +
    "AFK run rejected: npx tsx .sandcastle/main.mts exited 3: boom\n";
  assert.equal(decorateConsole(input),
    "▶ ISSUE #186 : the console shows four signals\n" +
    "✓ ISSUE #186 : the console shows four signals\n" +
    "⏸ ISSUE #169 : [title unresolved] — commented, skipped\n" +
    "✘ ISSUE #42 : [title unresolved]\n" +
    "✔ ISSUE #186 closed on merge — 1 commit synced to main · tracker state: closed · a1b2c3d #186: close the loop\n" +
    "■ RUN END — 1 issue touched: #186 · 1 commit synced to main\n" +
    "==> The AFK run's end-of-run sync refused — this run's commits are safe on the staging branch (afk/staging).\n" +
    "==> The AFK run's sync is testing the merged tree before landing — afk/staging is ahead of main and the merge is not a fast-forward; dependency install + the suite run in a throwaway worktree, up to 600s each, output captured (silence here is expected).\n" +
    "==> The AFK run's automatic sync back onto main failed — your work is safe on the preserved branch.\n" +
    "==> AFK baseline: 1abe75a12345 · green · 213s\n" +
    "==> AFK baseline: 1abe75a12345 · red-suite · 240s · failed: vito/back-end\n" +
    "==> AFK probe: 1abe75a12345 · green · 412s\n" +
    "==> AFK probe: 1abe75a12345 · red · 88s · failed: suite\n" +
    "==> AFK candidate: 1abe75a12345 · container green · host green · 88s+240s · diagnostic\n" +
    "==> AFK candidate: 1abe75a12345 · container red · host not-run · 12s+0s · diagnostic · failed: suite (container-only)\n" +
    "==> AFK landings: 1 of tonight's 4 queued tickets declare a scope a human has to land — #101 tools/hook.sh\n" +
    "==> AFK landings: the night works them anyway; the exit files a ready-for-human merge-blocked bug whose repair step is the morning\n" +
    "AFK guard: final model turn errored (boom) — exiting 1 after the sync (see #17/#18).\n" +
    "AFK run rejected: npx tsx .sandcastle/main.mts exited 3: boom\n",
    "admission strips the banner rules/blanks — the pentad's payload line alone reaches the console");
});

test("#263 console mode drops the pinned firehose: the whole drop set, banner-wrapped or raw", () => {
  const input =
    banner("▶ ITERATION 1/3") +
    banner("■ QUEUE DRAINED — agent signaled completion after 2 iteration(s).") +
    banner("iteration 1/20\n▶ ISSUE #186 : dropped only because the companion rides along") +
    "iteration 2/20\n" +
    "\n" + RULE + "\n\n" +
    "  agent branch: sandcastle/x · raw run log: tail -F .sandcastle/logs/main-sandcastle-x.log\n" +
    "◀ previous run archived to afk-20261022-220000.log at 22:00:00\n" +
    "==> AFK run starting (image sandcastle:afk) — human log: .sandcastle/logs/afk.log\n" +
    "==> AFK baseline took 341s — over the 300s target\n" +
    "==> AFK baseline near-miss, no colon-suffix\n" +
    "==> AFK probe near-miss, no colon-suffix\n" +
    "==> AFK candidate near-miss, no colon-suffix\n" +
    "WARNING: AFK run exited 1 — human log: .sandcastle/logs/afk.log\n" +
    "    Step 1 — run the merge yourself; this time git prints WHY it failed:\n" +
    "    Preserved branch: afk/staging\n" +
    "hint: try the repair above\n" +
    "fatal: not possible to fast-forward, aborting.\n" +
    "(FiberFailure) SyncError: Merge of 'afk/staging' onto main failed with exit code 128\n" +
    "prose paragraph the firehose must never render on the console\n";
  assert.equal(decorateConsole(input), "▶ ISSUE #186 : dropped only because the companion rides along\n",
    "the drop set: iteration banners, QUEUE DRAINED, the i/N companion line (dropped even where it rides inside an admitted pick pentad — it is decoration the console never shows), rules, blanks, both pointers, the launcher's own info line, WARNING, indented guide bodies, hint:/fatal:, the sync wall, prose — while the pick itself survives");
});

test("#263 console mode is stateless: output is concatenative across invocations (no #193-style remembered state)", () => {
  const a = banner("▶ ISSUE #186 : first");
  const b = banner("▶ ITERATION 1/3") + banner("iteration 1/3\n✓ ISSUE #186 : second");
  assert.equal(decorateConsole(a + b), decorateConsole(a) + decorateConsole(b),
    "admission is prefix-matched per line; unlike the pass-through decorator no counter or pending pointer is ever read or written — the same input yields the same output on every invocation");
  assert.equal(decorateConsole(b), "✓ ISSUE #186 : second\n",
    "the iteration banner drops, its companion line drops with it, the admitted line is unaffected by what preceded it");
});

test("#263 golden transcript: a representative verbose run — the log keeps every byte, the console shows only the four signals", () => {
  const raw = [
    "==> AFK run starting (image sandcastle:afk) — human log: .sandcastle/logs/afk.log",
    "[Agent] Started on branch sandcastle/20261022-220000-afe186",
    "  tail -f .sandcastle/logs/main-sandcastle-20261022-220000-afe186.log",
    "Iteration 1/20",
    "The agent reads the issue and plans the change, in long prose the console must never show.",
    "AFK▶ #186 the console shows four signals",
    "More prose about the implementation.",
    "Iteration 2/20",
    "The agent edits files and tests, narrating everything.",
    "AFK✔ #186 closed",
    "Agent signaled completion after 2 iteration(s).",
  ].join("\n") + "\n";
  const log = decorate(raw, { map: { 186: "collapse the console to four signals" } });
  assert.equal(log,
    "==> AFK run starting (image sandcastle:afk) — human log: .sandcastle/logs/afk.log\n" +
    "  agent branch: sandcastle/20261022-220000-afe186 · raw run log: tail -F .sandcastle/logs/main-sandcastle-20261022-220000-afe186.log\n" +
    banner("▶ ITERATION 1/20") +
    "The agent reads the issue and plans the change, in long prose the console must never show.\n" +
    banner("iteration 1/20\n▶ ISSUE #186 : collapse the console to four signals") +
    "More prose about the implementation.\n" +
    banner("▶ ITERATION 2/20") +
    "The agent edits files and tests, narrating everything.\n" +
    banner("✓ ISSUE #186 : collapse the console to four signals") +
    banner("■ QUEUE DRAINED — agent signaled completion after 2 iteration(s)."),
    "the decorated log bytes are unchanged by #263 — the console filter never feeds back into the log");
  assert.equal(decorateConsole(log),
    "▶ ISSUE #186 : collapse the console to four signals\n" +
    "✓ ISSUE #186 : collapse the console to four signals\n",
    "the two issue signals are the only lines a healthy run's log contributes to the console");
  assert.equal(decorateConsole(banner("■ RUN END — 1 issue touched: #186 · 1 commit synced to main")),
    "■ RUN END — 1 issue touched: #186 · 1 commit synced to main\n");
});
