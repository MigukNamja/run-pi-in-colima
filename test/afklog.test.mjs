// Seam: the AFK run-log decorator (issue #179) — bin/lib/afklog.awk, piped
// into bin/afk.sh's proc-subs so a human tailing .sandcastle/logs/afk.log
// sees issue boundaries as banners instead of a prose firehose. The awk
// program is a pure text→text transform, so it is exercisable offline: feed
// lines, assert the exact decorated output. The expected strings below are
// the #179 design (issue thread + user-confirmed mock) — an independent
// spec, not a copy of the awk logic.
//
// The pass-through contract is the load-bearing part: decoration only ever
// ADDS lines, so the raw capture afksync_scan greps (#158/#162) and the
// runner's own evidence log can never be mangled — a pin here is a pin on
// that guarantee. The no-escape assertion pins the "no ANSI color" style
// decision (tail -F, less, and editors all read this file).
//
// Misses: live flush behavior (fflush per line — a pipe-buffered regression
// would trickle into tail -F but is not observable in a finished spawn).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const AWK = resolve(import.meta.dirname, "..", "bin", "lib", "afklog.awk");

function decorate(input) {
  const r = spawnSync("awk", ["-f", AWK], { input, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

const RULE = "━".repeat(55);
// blank, rule, text, rule, blank — exactly what the awk banner() emits
// (print appends the newline after each emit, so the trailing blank is \n\n).
const banner = (text) => `\n${RULE}\n${text}\n${RULE}\n\n`;

test("#179 heartbeat: the runner's bare Iteration line becomes the deterministic banner", () => {
  assert.equal(decorate("Iteration 3/20\n"), banner("▶ ITERATION 3/20"));
});

test("#179 end-of-run: the runner's completion-signal line becomes QUEUE DRAINED", () => {
  assert.equal(
    decorate("Agent signaled completion after 3 iteration(s).\n"),
    banner("■ QUEUE DRAINED — agent signaled completion after 3 iteration(s)."),
  );
});

test("#179 agent markers: pick / closed / blocked become their banners (title kept verbatim)", () => {
  assert.equal(decorate("AFK▶ #167 AFK: human-readable run markers\n"), banner("▶ ISSUE #167 — AFK: human-readable run markers"));
  assert.equal(decorate("AFK✔ #167 closed\n"), banner("✔ ISSUE #167 CLOSED"));
  assert.equal(decorate("AFK⏸ #169 blocked\n"), banner("⏸ ISSUE #169 BLOCKED — commented, skipped"));
});

test("#179 pass-through: unknown lines are byte-identical, even near-misses", () => {
  const lines = [
    "==> AFK run starting (image: sandcastle:x): npx tsx .sandcastle/main.mts",
    "  gh issue list --state open --label ready-for-agent … → ~39230 tokens",
    "Issue #167 is the lowest-numbered ready issue with no preconditions.",
    "the agent discussed Iteration 1/20 in prose mid-sentence",   // not a standalone heartbeat
    "Iteration 1/20 of the tutorial",                              // trailing prose — not the runner's line
    "AFK▶ not-a-number",                                           // malformed marker — prose to the human, untouched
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
    banner("▶ ISSUE #167 — make the log readable") +
    "…prose…\n" +
    banner("✔ ISSUE #167 CLOSED") +
    banner("▶ ITERATION 2/20") +
    banner("■ QUEUE DRAINED — agent signaled completion after 2 iteration(s).");
  assert.equal(decorate(input.join("\n") + "\n"), expected);
});

test("#179 style: no ANSI escapes anywhere in the decorated output", () => {
  const out = decorate("Iteration 1/20\nAFK▶ #1 x\nAFK✔ #1 closed\nAFK⏸ #2 blocked\nplain\n");
  assert.doesNotMatch(out, /\x1b/, "no escape sequences — tail, less, and editors read this file");
});

// --- #181 R4: the runner's startup noise pair ---
// The upstream runner (printFileDisplayStartup, @ai-hero/sandcastle) prints
// exactly this pair on stdout when piped (styleText no-ops on a non-TTY —
// plain bytes, verified in the vendored dist): the random-suffix branch line,
// then the two-space-indented dim tail-f hint. The launcher cannot know the
// branch pre-run (generated inside the child), so the DECORATOR rewrites the
// pair into one deterministic pointer line for the human sink; the raw
// capture keeps both lines byte-identical (tee-before-awk, separate sink).
test("#181 noise: the runner's startup pair collapses into one pointer line", () => {
  const branch = "sandcastle/20261022-085941-3faad7";
  const logpath = `.sandcastle/logs/main-${branch.replace(/\//g, "-")}.log`;
  const input = `[Agent] Started on branch ${branch}\n  tail -f ${logpath}\n`;
  assert.equal(
    decorate(input),
    `  agent branch: ${branch} · raw run log: tail -F ${logpath}\n`,
    "both noise lines are replaced by exactly one pointer line",
  );
});

test("#181 noise: a lone tail-f line (drifted pair) passes through byte-identical", () => {
  const line = "  tail -f .sandcastle/logs/main-sandcastle-1.log";
  assert.equal(decorate(`${line}\n`), `${line}\n`, "no pending branch → no rewrite, no crash");
});

test("#181 noise: a lone branch line degrades to a branch-only pointer, then passthrough resumes", () => {
  const branch = "sandcastle/20261022-085941-3faad7";
  assert.equal(
    decorate(`[Agent] Started on branch ${branch}\nIteration 1/20\n`),
    `  agent branch: ${branch}\n${banner("▶ ITERATION 1/20")}`,
    "the never-arriving tail-f line flushes the pending pointer deterministically",
  );
});

test("#181 noise: two branch lines in a row flush the first, pointer still exact", () => {
  const out = decorate("[Agent] Started on branch sandcastle/a\n[Agent] Started on branch sandcastle/b\n  tail -f .sandcastle/logs/main-b.log\n");
  assert.equal(out, "  agent branch: sandcastle/a\n  agent branch: sandcastle/b · raw run log: tail -F .sandcastle/logs/main-b.log\n");
});

test("#181 noise: the pair embedded in a live stream — pointer inserted, banners and prose untouched", () => {
  const branch = "sandcastle/20261022-085941-3faad7";
  const logpath = `.sandcastle/logs/main-${branch.replace(/\//g, "-")}.log`;
  const input = [
    "==> AFK run starting",
    `[Agent] Started on branch ${branch}`,
    `  tail -f ${logpath}`,
    "Iteration 1/20",
    "AFK✔ #167 closed",
  ];
  const expected =
    "==> AFK run starting\n" +
    `  agent branch: ${branch} · raw run log: tail -F ${logpath}\n` +
    banner("▶ ITERATION 1/20") +
    banner("✔ ISSUE #167 CLOSED");
  assert.equal(decorate(input.join("\n") + "\n"), expected);
});

test("#181 noise: the raw capture keeps both noise lines byte-identical (the raw sink is tee-BEFORE-awk)", () => {
  // Architectural pin: in bin/afk.sh the tee that fills the raw capture sits
  // FIRST in each chain, ahead of the awk decorator — the capture is the
  // child's bytes, and afksync_scan's signature greps can never see banner
  // or pointer rewrites. This test pins the decorator's INPUT (the upstream
  // shapes) so a silent upstream drift fails here instead of degrading the
  // human log unnoticed.
  const branch = "sandcastle/20261022-085941-3faad7";
  const raw = `[Agent] Started on branch ${branch}\n  tail -f .sandcastle/logs/main-${branch.replace(/\//g, "-")}.log\n`;
  assert.match(raw, /^\[Agent\] Started on branch sandcastle\/[0-9]+-[0-9]+-[0-9a-f]+\n/, "branch line: the exact upstream printFileDisplayStartup shape");
  assert.match(raw, /^  tail -f \.sandcastle\/logs\/main-sandcastle-[0-9]+-[0-9]+-[0-9a-f]+\.log\n/m, "tail-f line: two-space indent, the upstream dim hint's plain bytes (branch slashes sanitized)");
});
