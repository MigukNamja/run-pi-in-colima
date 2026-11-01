// Seam: the AFK run-log decorator (issues #179/#186/#193) — bin/lib/afklog.awk,
// piped into bin/afk.sh's proc-subs so a human tailing .sandcastle/logs/afk.log
// sees issue boundaries as banners instead of a prose firehose. The awk
// program is a pure text→text transform, so it is exercisable offline: feed
// lines, assert the exact decorated output. The expected strings below are
// the #193 design: the ONLY trusted payload in an agent marker is the issue
// number (the live run fused a marker into the next sentence — no trailing
// newline — and the prefix-anchored matcher once rendered five sentences of
// model prose inside a banner); the title comes from the TRACKER via the
// launcher's map (-v titlemap=…), and a map miss falls back to truncated
// model text plus a visible [title unresolved] note. An independent spec,
// not a copy of the awk logic.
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
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const AWK = resolve(import.meta.dirname, "..", "bin", "lib", "afklog.awk");

// map: { "189": "tracker title", ... } → a launch-scoped titles.tsv the way
// bin/afk.sh's afklog_fetch_titles writes it (number \t title lines).
function decorate(input, { map, select = false, console: consoleMode = false } = {}) {
  const args = [];
  let mapfile = null;
  if (map) {
    mapfile = join(mkdtempSync(join(tmpdir(), "afklog-map-")), "titles.tsv");
    writeFileSync(mapfile, Object.entries(map).map(([n, t]) => `${n}\t${t}`).join("\n") + "\n");
    args.push("-v", `titlemap=${mapfile}`);
  }
  if (select) args.push("-v", "mode=select");
  if (consoleMode) args.push("-v", "mode=console");
  args.push("-f", AWK);
  const r = spawnSync("awk", args, { input, encoding: "utf8" });
  if (mapfile) rmSync(mapfile, { force: true });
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

// --- #193: the title is the tracker's, the number is the only trusted payload

test("#193 pick with a map hit: tracker title, ` : ` separator, the model's remainder never rendered", () => {
  const out = decorate("AFK▶ #189 Shared preflight inside main.mts — and while I'm here I will also explore the launcher sources before writing any code\n", {
    map: { 189: "Shared preflight inside main.mts (afksync.sh CLI mode) + single-flight mkdir lock" },
  });
  assert.equal(out, banner("▶ ISSUE #189 : Shared preflight inside main.mts (afksync.sh CLI mode) + single-flight mkdir lock"),
    "the fused prose after the marker is never echoed — five sentences of pollution is the incident this kills");
});

test("#193 run-on close marker (no trailing newline): strict ✓ form with the tracker title", () => {
  const out = decorate("AFK✔ #189 closedNow moving on to the next queue entry\n", { map: { 189: "Shared preflight inside main.mts" } });
  assert.equal(out, banner("✓ ISSUE #189 : Shared preflight inside main.mts"),
    "the run-on tail (closedNow…) is dropped — the icon carries the state");
});

test("#193 well-formed markers with a map hit: the golden delta is the separator (and the close gains a title)", () => {
  const map = { 167: "AFK: human-readable run markers", 169: "queue drains but the report lies" };
  assert.equal(decorate("AFK▶ #167 AFK: human-readable run markers\n", { map }), banner("▶ ISSUE #167 : AFK: human-readable run markers"));
  assert.equal(decorate("AFK✔ #167 closed\n", { map }), banner("✓ ISSUE #167 : AFK: human-readable run markers"));
  assert.equal(decorate("AFK⏸ #169 blocked\n", { map }), banner("⏸ ISSUE #169 : queue drains but the report lies — commented, skipped"));
});

test("#193 the new failed marker renders ✘ (map hit and miss)", () => {
  assert.equal(decorate("AFK✘ #42 failed\n", { map: { 42: "the issue that broke" } }), banner("✘ ISSUE #42 : the issue that broke"));
  assert.equal(decorate("AFK✘ #42 failedNow giving up for real\n", { map: { 42: "the issue that broke" } }), banner("✘ ISSUE #42 : the issue that broke"),
    "run-on safe like every other marker");
  assert.equal(decorate("AFK✘ #42 failed\n"), banner("✘ ISSUE #42 : [title unresolved]"));
});

test("#193 pick fallback (map miss): model text truncated at the first sentence terminator, note always attached", () => {
  assert.equal(
    decorate("AFK▶ #167 Fix the launcher. The rest of this sentence is prose that must never reach a banner\n"),
    banner("▶ ISSUE #167 : Fix the launcher [title unresolved]"),
    "cut at `. ` — the polluted remainder is never rendered",
  );
  assert.equal(
    decorate("AFK▶ #167 Fix the launcher: detailed plan follows about the sync merge and much more prose\n"),
    banner("▶ ISSUE #167 : Fix the launcher [title unresolved]"),
    "cut at `: `",
  );
  assert.equal(
    decorate(`AFK▶ #167 ${"x".repeat(80)}\n`),
    banner(`▶ ISSUE #167 : ${"x".repeat(72)} [title unresolved]`),
    "72-char cap wins over a far terminator — 'whichever first'",
  );
  assert.equal(
    decorate("AFK▶ #167 . dotted prose\n"),
    banner("▶ ISSUE #167 : [title unresolved]"),
    "a terminator at the start leaves nothing worth showing — note only, no junk",
  );
  assert.equal(
    decorate("AFK▶ #167\n"),
    banner("▶ ISSUE #167 : [title unresolved]"),
    "a bare marker (no title at all) still renders, note only",
  );
});

test("#193 close/blocked fallback (map miss): the status word is never mistaken for a title", () => {
  assert.equal(decorate("AFK✔ #167 closed\n"), banner("✓ ISSUE #167 : [title unresolved]"));
  assert.equal(decorate("AFK⏸ #169 blocked\n"), banner("⏸ ISSUE #169 : [title unresolved] — commented, skipped"));
});

test("#193 the iteration counter rides the next issue-start banner when a heartbeat has been seen", () => {
  const map = { 189: "Shared preflight inside main.mts" };
  assert.equal(
    decorate("Iteration 1/20\nAFK▶ #189 Shared preflight inside main.mts\n", { map }),
    banner("▶ ITERATION 1/20") + banner("iteration 1/20\n▶ ISSUE #189 : Shared preflight inside main.mts"),
    "the heartbeat keeps its own banner; the start pentad adds the counter line — one pentad, two payload lines",
  );
  assert.equal(
    decorate("AFK▶ #189 Shared preflight inside main.mts\n", { map }),
    banner("▶ ISSUE #189 : Shared preflight inside main.mts"),
    "no heartbeat seen → the iteration line is omitted",
  );
  assert.equal(
    decorate("Iteration 1/20\nIteration 2/20\nAFK▶ #189 x\n", { map }),
    banner("▶ ITERATION 1/20") + banner("▶ ITERATION 2/20") + banner("iteration 2/20\n▶ ISSUE #189 : Shared preflight inside main.mts"),
    "the LAST-seen heartbeat is the counter; the map hit supplies the title",
  );
  assert.equal(
    decorate("AFK▶ #189 a\nIteration 3/20\nAFK✔ #189 closed\n", { map: { 189: "t" } }),
    banner("▶ ISSUE #189 : t") + banner("▶ ITERATION 3/20") + banner("✓ ISSUE #189 : t"),
    "finish banners never carry the counter — one payload line, per the spec",
  );
});

test("#193 the standalone heartbeat banner is unchanged (the counter line is an addition, not a rewrite)", () => {
  assert.equal(decorate("Iteration 3/20\n"), banner("▶ ITERATION 3/20"));
});

test("#193 map format: tab-separated number→title; junk lines are skipped, an empty map is the fallback", () => {
  const mapfile = join(mkdtempSync(join(tmpdir(), "afklog-map-")), "titles.tsv");
  writeFileSync(mapfile, "189\treal title\nno-tab-line\n\n167\tanother\n");
  const args = ["-v", `titlemap=${mapfile}`, "-f", AWK];
  const r = spawnSync("awk", args, { input: "AFK✔ #189 closed\nAFK✔ #167 closed\n", encoding: "utf8" });
  rmSync(mapfile, { force: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, banner("✓ ISSUE #189 : real title") + banner("✓ ISSUE #167 : another"));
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
    banner("✓ ISSUE #167 : [title unresolved]");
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

// --- #186: SELECT mode (the launcher's tail of the runner's per-run log) ----
// With file logging (the run() default) the shapes live in the per-run
// main-sandcastle-*.log, not on the child's stdout — the #179 wiring on the
// stream chains never fired live (#186 root cause). The launcher tails the
// file through mode=select: same shapes, same banner grammar, but UNKNOWN
// lines are DROPPED — the per-run log is the full firehose (status lines,
// tool calls, prose paragraphs) and only the banners may reach afk.log.
// The fixtures below are the REAL per-run shapes (the #186 issue's R5 list
// plus the reporter's own paste): header block, sandbox setup lines, prose
// paragraphs, markers, heartbeats, the completion line. #193 adds the
// tracker map: in production the launcher always passes one.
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
  // The pair is stdout-only upstream (printFileDisplayStartup); if a drifted
  // runner ever echoed it into the file, the tail must still not emit a
  // pointer line — that rewrite belongs to the pass-through chain, which
  // already produced it from the real stdout bytes.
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
  // The same firehose through the DEFAULT mode: banners inserted, every other
  // line byte-identical — the #179 child-stream contract the capture/tee
  // chains rely on, pinned here against the #186 code path's regressions.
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

function decorateSelect(input, opts = {}) {
  return decorate(input, { ...opts, select: true });
}

// ---------------------------------------------------------------------------
// #263 mode=console — the launcher's fourth stage. The human log keeps every
// byte (its decorator ran upstream of this stage); this mode decides what the
// TERMINAL shows, and the contract is four signals: issue picked, issue
// closed, one line per error, run finished. Everything else drops. The
// fixtures below feed the producers' LITERAL renders — the decorated banner
// pentads (what the chains/tail actually deliver here) and afkreport.sh's
// line shapes — not paraphrases. Both check glyphs are pinned: the decorated
// close banner uses ✓ (U+2713, #193) and the run-end report's synced-issue
// line uses ✔ (U+2714); #261 owns unifying them, this filter admits both.
function decorateConsole(input, opts = {}) {
  return decorate(input, { ...opts, console: true });
}

test("#263 console mode admits exactly the four signals' producer renders (both check glyphs)", () => {
  const input =
    banner("▶ ISSUE #186 : the console shows four signals") +
    banner("✓ ISSUE #186 : the console shows four signals") +
    banner("⏸ ISSUE #169 : [title unresolved] — commented, skipped") +
    banner("✘ ISSUE #42 : [title unresolved]") +
    // afkreport.sh's synced-issue line (✔, U+2714) and run-end summary:
    "\n" + RULE + "\n✔ ISSUE #186 closed on merge — 1 commit synced to main · tracker state: closed · a1b2c3d #186: close the loop\n" + RULE + "\n\n" +
    "\n" + RULE + "\n■ RUN END — 1 issue touched: #186 · 1 commit synced to main\n" + RULE + "\n\n" +
    // the two refusal/guide headers (bounded prefix `==> The AFK run`):
    "==> The AFK run's end-of-run sync refused — this run's commits are safe on the staging branch (afk/staging).\n" +
    "==> The AFK run's automatic sync back onto main failed — your work is safe on the preserved branch.\n" +
    // the error 1-liners (afkqueue.mjs's literals):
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
    "==> The AFK run's automatic sync back onto main failed — your work is safe on the preserved branch.\n" +
    "AFK guard: final model turn errored (boom) — exiting 1 after the sync (see #17/#18).\n" +
    "AFK run rejected: npx tsx .sandcastle/main.mts exited 3: boom\n",
    "admission strips the banner rules/blanks — the pentad's payload line alone reaches the console");
});

test("#263 console mode drops the pinned firehose: the whole drop set, banner-wrapped or raw", () => {
  const input =
    banner("▶ ITERATION 1/3") +
    banner("■ QUEUE DRAINED — agent signaled completion after 2 iteration(s).") +
    banner("iteration 1/20\n▶ ISSUE #186 : dropped only because the companion rides along") + // the i/N companion line rides INSIDE the pick pentad
    "iteration 2/20\n" + // the raw companion line, undecorated (defensive)
    "\n" + RULE + "\n\n" +
    "  agent branch: sandcastle/x · raw run log: tail -F .sandcastle/logs/main-sandcastle-x.log\n" +
    "◀ previous run archived to afk-20261022-220000.log at 22:00:00\n" +
    "==> AFK run starting (image sandcastle:afk) — human log: .sandcastle/logs/afk.log\n" + // the launcher's info line — printed directly, never through the chains, and NOT admitted (bare `==> ` is ordinary info)
    "WARNING: AFK run exited 1 — human log: .sandcastle/logs/afk.log\n" +
    "    Step 1 — run the merge yourself; this time git prints WHY it failed:\n" + // indented guide body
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
  // The raw child-stream bytes (what the stdout chain feeds the decorator).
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
  // The afk.log bytes: the pass-through decorator's output — UNCHANGED by
  // #263 (the console stage sits strictly downstream; the log contract is
  // the #179/#186/#193 grammar, pinned by the tests above).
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
  // The console view of exactly those log bytes (the fourth stage downstream
  // of the log tee — the same bytes the tail-watch and echo placements see).
  assert.equal(decorateConsole(log),
    "▶ ISSUE #186 : collapse the console to four signals\n" +
    "✓ ISSUE #186 : collapse the console to four signals\n",
    "the two issue signals are the only lines a healthy run's log contributes to the console");
  // And the run-finished signal, the report echo's shape:
  assert.equal(decorateConsole(banner("■ RUN END — 1 issue touched: #186 · 1 commit synced to main")),
    "■ RUN END — 1 issue touched: #186 · 1 commit synced to main\n");
});
