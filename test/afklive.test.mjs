// Seam: the #186 live-banner tail — bin/afk.sh's background watcher that
// follows the runner's per-run log through the decorator's SELECT mode. With
// file logging (the run() default) the Iteration heartbeats, the completion
// line and the agent's AFK▶/AFK✔/AFK⏸ markers are written into that file, and
// the child's stdout carries only the startup pair — so the #179 decorator on
// the stream chains never fired live and afk.log sat silent between the
// header and the run-end report. The fix is launcher-owned (main.mts is
// provisioned only-if-absent): a bounded watcher polls the capture for the
// startup pair, then tails the named file through `awk -v mode=select`, which
// admits the five banner shapes and DROPS the firehose; the launcher stops
// the tail before any post-run sink appends.
//
// #253 sharpened the runner's log contract and the parity duty:
// - the per-run log is BRANCH-STABLE and append-mode (the runner derives
//   sanitizeBranchForFilename(branch) + ".log" and writes flag:"a"), so it
//   holds EVERY prior run's sections — the stub names that shape
//   (sanitized-branch.log, append; no per-launch `main-*` name), and the
//   replay-guard case seeds historical sections before the launch and asserts
//   none of their banners decorate afk.log or the console while the current
//   run's do, exactly once;
// - the console mirrors the human log: every post-run sink (run-end report,
//   sync-failed banner, rotation pointer) must appear on both sinks, exactly
//   once per sink;
// - liveness: a dedicated async-spawn case pins console arrival DURING the
//   run (the reporter-confirmed stall class) — the stub prints the pair, then
//   sleeps, then writes a late section; the timing claim pinned is stated in
//   that test.
//
// Asserted: banners reach afk.log live (before the run-end report), the
// firehose stays out, the pointer line still comes from the child-stream
// chain, prior-run history never replays (R1), the raw capture keeps the pair
// byte-identical (R3 — the tail only reads), the child's exit code is
// preserved on every path, a drifted runner (no pair) degrades to the
// pre-#186 behavior without hanging, and no orphaned `tail -F` outlives the
// launch (R4).
//
// Misses: the real runner's timing (the stub's sandbox delay stands in for
// the docker boot), a real Ctrl-C (the process-group kill is not observable
// from spawnSync — the killed-tail path is exercised via the normal exit).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const AFK_SH = resolve(ROOT, "bin", "afk.sh");
const AFKSYNC = resolve(ROOT, "bin", "lib", "afksync.sh");
const AFKREPORT = resolve(ROOT, "bin", "lib", "afkreport.sh");
const AWKLOG = resolve(ROOT, "bin", "lib", "afklog.awk");
const AFKMARK = resolve(ROOT, "bin", "lib", "afkmark.mjs");   // #266: the file-tail re-chunker ships with the launcher
const AFKLOGROTATE = resolve(ROOT, "bin", "lib", "afklogrotate.sh");   // #233: the launcher tail includes the success-path rotation

const RULE = "━".repeat(55);

// The stub's agent branch and its per-run log path. #253 R3: the REAL runner
// names the log after the branch — sanitizeBranchForFilename(branch) + ".log"
// (node_modules/@ai-hero/sandcastle/dist/index.js buildLogFilename; main.mts
// passes no `name`, so no suffix) — and appends, so the path is stable across
// launches and accumulates whole runs. The old per-launch `main-<branch>.log`
// shape was the #186 premise and is gone.
const BRANCH = "sandcastle/20261022-220000-afe186";
const LOGPATH = `.sandcastle/logs/${BRANCH.replace(/[/\\:*?"<>|]/g, "-")}.log`;
const WALL =
  `SyncError: Merge of '${BRANCH}' onto 'main' failed. The temporary branch '${BRANCH}' has been preserved. To retry: git merge ${BRANCH}, then clean up: git branch -D ${BRANCH}\n`;

// The stub runner: startup pair on stdout (printFileDisplayStartup's shape,
// byte-for-byte what afklog.test.mjs pins), a sandbox-boot delay during which
// the launcher's watcher must catch the pair, then the per-run log with the
// real shapes (afklog.test.mjs's select-mode fixtures), an optional late
// section written AFTER the delay (only a genuinely following, live tail can
// surface it), an optional sync wall on stderr, and the caller's exit code.
// The log write is an APPEND (>> — the real runner writes flag:"a"), so
// history pre-seeded into the same file stays in place.
const STUB_NPX = [
  "#!/usr/bin/env bash",
  "mkdir -p .sandcastle/logs",
  "{",
  '  printf \'%s\\n\' "--- Run started: 2026-10-22T22:00:00.000Z"',
  '  printf \'%s\\n\' "Sandcastle Run"',
  '  printf \'%s\\n\' "  Agent: pi"',
  '  printf \'%s\\n\' "Setting up sandbox done (0.2s)"',
  '  printf \'%s\\n\' "Expanding shell expressions …"',
  '  printf \'%s\\n\' "Agent started"',
  '  printf \'%s\\n\' "AFK▶ #186 live banners reach the human log"',
  '  printf \'%s\\n\' "Iteration 1/3"',
  '  printf \'%s\\n\' "prose paragraph — the firehose must stay out of afk.log"',
  '  printf \'%s\\n\' "AFK✔ #186 closed"',
  '  printf \'%s\\n\' "Agent signaled completion after 1 iteration(s)."',
  '} >> "' + LOGPATH + '"',
  "# the pair is printed only once the log exists — the real runner's hint",
  "# names a file its logging setup has already created",
  'if [[ -z "${AFKLIVE_NO_PAIR:-}" ]]; then',
  '  printf \'%s\\n\' "[Agent] Started on branch ' + BRANCH + '"',
  '  printf \'%s\\n\' "  tail -f ' + LOGPATH + '"',
  "fi",
  'printf \'%s\\n\' "STUB-SLEEPING"   # liveness marker: the run is in flight from here',
  'sleep "${AFKLIVE_PAIR_DELAY:-0}"   # the run works while the tail follows',
  'if [[ -n "${AFKLIVE_LATE:-}" ]]; then',
  "  {",
  '    printf \'%s\\n\' "Iteration 2/3"',
  '    printf \'%s\\n\' "AFK▶ #187 late banners still arrive live"',
  '    printf \'%s\\n\' "Agent signaled completion after 2 iteration(s)."',
  '  } >> "' + LOGPATH + '"',
  "fi",
  "# #266: the fused-record shape — the pick and its close land WITHOUT any",
  "# terminating newline, growing one unterminated line for the whole working",
  "# phase (the runner's file logger appends streamed prose raw). The pick is",
  "# written after the pair, mid-flight; the close is fused into the pick's",
  "# line after another sleep. A tail that waits for the newline shows nothing",
  "# until end of turn — the stall this pins.",
  'if [[ -n "${AFKLIVE_FUSED:-}" ]]; then',
  "  {",
  "    printf '%s' \"AFK▶ #188 fused-marker banner lands live without any newline\"",
  '    sleep "${AFKLIVE_FUSED_DELAY:-3}"',
  "    printf '%s' \" — prose continues and then AFK✔ #188 closed\"",
  "    sleep 1",
  "    printf '%s\\n' \"\"",
  '    printf \'%s\\n\' "Iteration 2/3"',
  '    printf \'%s\\n\' "Agent signaled completion after 2 iteration(s)."',
  "  } >> \"" + LOGPATH + "\"",
  "  sleep 1.5   # a real run keeps working after its completion line — the tail gets a read window before the R4 kill",
  "fi",
  'if [[ -n "${AFKLIVE_WALL:-}" ]]; then printf \'%s\' "$AFKLIVE_WALL" >&2; fi',
  'exit "${AFKLIVE_EXIT:-0}"',
  "",
].join("\n");

function launcherTail() {
  const src = readFileSync(AFK_SH, "utf8");
  const at = src.indexOf("source bin/lib/afksync.sh");
  assert.ok(at > 0, "committed launcher must carry the recovery tail (the #186 watcher lives inside it)");
  return src.slice(at);
}

function harness({ pairDelay = "1.5", exit = "0", noPair = false, wall = "", ghMode = "", ghTimeout = "", late = false, fused = false, fusedDelay = "" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "afklive-e2e-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  mkdirSync(join(dir, "tmp"), { recursive: true }); // TMPDIR for the launcher's mktemp — captures land inside the fixture
  copyFileSync(AFKSYNC, join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(AFKREPORT, join(dir, "bin", "lib", "afkreport.sh"));
  copyFileSync(AWKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(AFKLOGROTATE, join(dir, "bin", "lib", "afklogrotate.sh"));
  copyFileSync(AFKMARK, join(dir, "bin", "lib", "afkmark.mjs"));   // #266: AFKMARK_ON requires the script beside afklog.awk
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "stub", "npx"), STUB_NPX);
  chmodSync(join(dir, "stub", "npx"), 0o755);
  // #193: the launcher fetches the title map from gh at launch. The stub gh
  // serves the same queue the stub runner picks from (issue 186), the
  // afklive way: fast, deterministic, overridable per-test — AFKLIVE_GH_MODE
  // = fail (exit 1: the fallback path) or hang (sleep past the watchdog).
  const GH_MODE_DEFAULT = "ok";
  writeFileSync(join(dir, "stub", "gh"), [
    "#!/usr/bin/env bash",
    'case "${AFKLIVE_GH_MODE:-' + GH_MODE_DEFAULT + '}" in',
    "  fail) exit 1 ;;",
    "  hang) sleep 30 ;;",
    "  *) printf '%s\\n' $'186\\tlive banners reach the human log (tracker)' ; printf '%s\\n' $'187\\tlate banners still arrive live' ;",
    "     if [[ -n \"${AFKLIVE_FUSED:-}\" ]]; then printf \'%s\\n\' $'188\\tfused-marker banner lands live (tracker)'; fi ;;",
    "esac",
    "",
  ].join("\n"));
  chmodSync(join(dir, "stub", "gh"), 0o755);
  const script = [
    "set -euo pipefail",
    'G=""; Y=""; R=""; O=""',
    'info() { printf \'%s\\n\' "$*"; }',
    'warn() { printf \'%s\\n\' "$*" >&2; }',
    'die()  { printf \'%s\\n\' "$*" >&2; exit 1; }',
    "ARGS=()",
    'IMG="sandcastle:fixture-afk"',
    launcherTail(),
  ].join("\n");
  const h = {
    dir,
    env: () => ({
      ...process.env,
      AFKLIVE_PAIR_DELAY: pairDelay,
      AFKLIVE_EXIT: String(exit),
      ...(noPair ? { AFKLIVE_NO_PAIR: "1" } : {}),
      ...(wall ? { AFKLIVE_WALL: wall } : {}),
      ...(ghMode ? { AFKLIVE_GH_MODE: ghMode } : {}),
      ...(ghTimeout ? { AFKLOG_TITLEMAP_TIMEOUT: ghTimeout } : {}),
      ...(late ? { AFKLIVE_LATE: "1" } : {}),
      ...(fused ? { AFKLIVE_FUSED: "1", ...(fusedDelay ? { AFKLIVE_FUSED_DELAY: fusedDelay } : {}) } : {}),
      AFKLOG_RUNLOG_POLL: "0.05",
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
      TMPDIR: join(dir, "tmp"),
    }),
    script,
    run: () =>
      spawnSync("bash", ["-c", script], {
        encoding: "utf8",
        cwd: dir,
        env: h.env(),
      }),
    // #253 liveness: an async variant so the test can observe the console
    // WHILE the launcher is still running (spawnSync returns only at exit).
    runAsync: () => spawn("bash", ["-c", script], { cwd: dir, env: h.env() }),
    afklog: () => readFileSync(join(dir, ".sandcastle", "logs", "afk.log"), "utf8"),
    // #233: a successful run rotates afk.log to a timestamped archive and
    // leaves the pointer — the run's transcript lives in the archive now.
    archive: () => {
      const logs = join(dir, ".sandcastle", "logs");
      const archives = readdirSync(logs).filter((f) => /^afk-\d{8}-\d{6}(-\d+)?\.log$/.test(f)).sort();
      assert.ok(archives.length > 0, "the success path must leave a timestamped archive of the finished log");
      return readFileSync(join(logs, archives[archives.length - 1]), "utf8");
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
  return h;
}

// The kept-capture probe (sync-failed path only): the capture lands in the
// fixture's TMPDIR under afksync.XXXXXX/capture.
function keptCapture(dir) {
  const tmp = join(dir, "tmp");
  if (!existsSync(tmp)) return null;
  const hits = [];
  for (const e of execSync(`find ${JSON.stringify(tmp)} -maxdepth 2 -name capture`, { encoding: "utf8" }).trim().split("\n")) {
    if (e) hits.push(e);
  }
  return hits.length === 1 ? readFileSync(hits[0], "utf8") : null;
}

// No orphaned tail may outlive the launch (R4): after the launcher exits, no
// process may still carry the fixture's per-run log path in its args.
// No orphaned tail may outlive the launch (R4): after the launcher exits, no
// tail-shaped process may still carry the fixture's per-run log path in its
// args. The matcher is shaped to exclude the launcher's own `bash -c
// <script>` whose argv embeds the stub's source text (it names the same
// relative path) — only actual tail/sh-runner command lines count — and a
// signal-killed tail can sit unreaped for a few ms, so a positive is
// re-checked once after a grace sleep before failing.
function assertNoOrphanTail(dir) {
  const hit = () => {
    const ps = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
    if (ps.status !== 0) return []; // no ps on this host — the launcher's own kill block is the guarantee
    return ps.stdout
      .split("\n")
      .filter((l) => /(^|\/)tail /.test(l) || /(^|\/)sh -c /.test(l))
      .filter((l) => l.includes(LOGPATH));
  };
  if (hit().length > 0) {
    spawnSync("sleep", ["0.5"]); // the launcher's own kill: give a dying tail its ms
    assert.deepEqual(hit(), [], "an orphaned tail -F outlived the launch");
  }
}

// Count occurrences of a needle in a string (banner-multiplicity checks).
const count = (s, needle) => s.split(needle).length - 1;

// Two whole finished runs, pre-seeded into the stage-stable per-run log
// BEFORE the launch (the #253 mechanism: the runner appends forever, so every
// later launch finds prior runs' banner shapes in the file). Counters and
// issue numbers are distinct from the stub's live section so a replay is
// unambiguous, and the title map knows neither #200 nor #233 — a replayed
// pick would render the "[title unresolved]" fallback this suite must never
// see.
const HISTORY_SECTIONS = [
  [
    "--- Run started: 2026-10-24T09:00:00.000Z",
    "Sandcastle Run",
    "Iteration 7/20",
    "AFK▶ #200 [Docs] Draft a Google Chat post for colleagues. Closed long ago.",
    "dead-run prose that must never decorate",
    "AFK✔ #200 closed",
    "Agent signaled completion after 7 iteration(s).",
  ],
  [
    "--- Run started: 2026-10-30T18:30:00.000Z",
    "Sandcastle Run",
    "Iteration 2/9",
    "AFK▶ #233 AFK human log goes stale across runs. Later fixed.",
    "AFK✔ #233 closed",
    "Agent signaled completion after 9 iteration(s).",
  ],
]
  .map((lines) => lines.join("\n") + "\n")
  .join("\n");

function seedHistory(dir) {
  mkdirSync(join(dir, ".sandcastle", "logs"), { recursive: true });
  writeFileSync(join(dir, LOGPATH), HISTORY_SECTIONS);
}

test("#186+#253 e2e: live banners decorate only THIS run — prior-run history never replays, firehose dropped, clean exit", () => {
  const h = harness({ exit: "0" });
  seedHistory(h.dir);
  try {
    const r = h.run();
    assert.equal(r.status, 0, `launcher must exit with the child's code; stderr: ${r.stderr}`);
    // #233: the success path rotates — afk.log holds only the pointer, the
    // transcript moved to the timestamped archive.
    assert.match(h.afklog(), /^◀ previous run archived to afk-\d{8}-\d{6}\.log at /m, "the successful run must rotate the log to the pointer line");
    const log = h.archive();
    // R1: the five shapes land — pick, heartbeat, close, drained — plus the
    // pointer line the child-stream chain still owns.
    assert.ok(log.includes(`▶ ISSUE #186 : live banners reach the human log (tracker)`), `pick banner missing or title not the tracker's:\n${log}`);
    assert.ok(!log.includes("live banners reach the human log\n") || log.includes("▶ ISSUE #186 : live banners reach the human log (tracker)"), "the model's marker text must never render raw");
    assert.ok(log.includes("▶ ITERATION 1/3"), `heartbeat banner missing:\n${log}`);
    assert.ok(log.includes("✓ ISSUE #186 : live banners reach the human log (tracker)"), `close banner missing (now tracker-titled, #193):\n${log}`);
    assert.ok(log.includes("■ QUEUE DRAINED — agent signaled completion after 1 iteration(s)."), `drained banner missing:\n${log}`);
    assert.ok(log.includes(`raw run log: tail -F ${LOGPATH}`), `pointer line missing (child-stream chain):\n${log}`);
    // R2: the firehose stays out — only banner shapes may cross from the tail.
    assert.ok(!log.includes("prose paragraph"), "a prose paragraph leaked from the per-run log into afk.log");
    assert.ok(!log.includes("--- Run started:"), "the run header leaked from the per-run log into afk.log");
    assert.ok(!log.includes("Setting up sandbox done"), "sandbox status leaked from the per-run log into afk.log");
    assert.ok(!log.includes("Agent started\n"), "the bare start line leaked from the per-run log into afk.log");
    // R1 (#253) replay guard: the two seeded historical runs' banners must
    // never decorate this run's sinks — not their picks, heartbeats, closes
    // or drained lines, and none of the map-miss fallback noise a replay
    // would have produced (both historical issues are absent from the
    // launch-time map).
    for (const n of ["#200", "#233"])
      assert.ok(!log.includes(n), `historical issue ${n} replayed into afk.log`);
    for (const ghost of ["▶ ITERATION 7/20", "▶ ITERATION 2/9", "after 7 iteration(s)", "after 9 iteration(s)", "dead-run prose", "[title unresolved]"])
      assert.ok(!log.includes(ghost), `replayed/fallback artifact in afk.log: ${ghost}`);
    // …and exactly once each for every banner family — a replay anywhere
    // shows up here as a multiplicity.
    assert.equal(count(log, "▶ ITERATION"), 1, "exactly one heartbeat banner");
    assert.equal(count(log, "■ QUEUE DRAINED"), 1, "exactly one drained banner");
    assert.equal(count(log, "▶ ISSUE #186"), 1, "exactly one pick banner");
    assert.equal(count(log, "✓ ISSUE #186"), 1, "exactly one close banner");
    assert.equal(count(log, "■ RUN END"), 1, "exactly one run-end summary");
    assert.equal(count(log, "✔ ISSUE #186 CLOSED"), 0, "no attribution banner here — the stub commits nothing, so the report degrades to its no-commits wording");
    assert.ok(log.indexOf("▶ ISSUE #186") < log.indexOf("■ RUN END"), "banners must precede the run-end report");
    // R2 (#253), filtered (#263): the console carries the run's issue
    // signals plus the report echo — each exactly once — and NONE of the
    // log-only firehose (iteration/drained banners, both pointer lines,
    // the stub's in-flight marker, the launch line's companions).
    assert.ok(r.stdout.includes("AFK run starting (image sandcastle:fixture-afk) — human log: .sandcastle/logs/afk.log"), "the ONE steady-state launch line (#263: the skip-build note, the old run-starting banner and the log pointer collapse into it)");
    for (const signal of ["▶ ISSUE #186 : live banners reach the human log (tracker)", "✓ ISSUE #186 : live banners reach the human log (tracker)", "■ RUN END"])
      assert.ok(r.stdout.includes(signal), `console is missing a signal: ${signal}`);
    assert.equal(count(r.stdout, "■ RUN END"), 1, "the report echoes to the console exactly once");
    for (const logOnly of ["▶ ITERATION 1/3", "■ QUEUE DRAINED", "raw run log: tail -F", "agent branch:", "STUB-SLEEPING", "◀ previous run archived to", "prose paragraph"])
      assert.ok(!r.stdout.includes(logOnly), `log-only firehose reached the console: ${logOnly}`);
    for (const ghost of ["#200", "#233", "▶ ITERATION 7/20", "after 9 iteration(s)", "[title unresolved]"])
      assert.ok(!r.stdout.includes(ghost), `replayed/fallback artifact on the console: ${ghost}`);
    assertNoOrphanTail(h.dir);
  } finally {
    h.cleanup();
  }
});

test("#186 e2e: sync-failure wall — the kept capture still carries the startup pair byte-identical (R3), rc preserved", () => {
  const h = harness({ exit: "1", wall: WALL });
  try {
    const r = h.run();
    assert.equal(r.status, 1, "the child's failure code must be preserved");
    const cap = keptCapture(h.dir);
    assert.ok(cap, "the capture must be kept on a sync failure (evidence)");
    assert.ok(cap.includes(`[Agent] Started on branch ${BRANCH}\n  tail -f ${LOGPATH}\n`), "the capture must keep the startup pair byte-identical — the tail only ever reads");
    assert.ok(!cap.includes("━"), "no banner may reach the raw capture");
    const log = h.afklog();
    assert.ok(log.includes("▶ ISSUE #186"), `the tail still decorated the run:\n${log}`);
    assert.ok(log.includes("sync failed"), "the run-end line must state the failed sync (#181)");
    // R2 (#253), filtered (#263): the sync-failed banner also reaches the
    // console (echoed through the console filter), the guide keeps its
    // 1-line header there; no rotation happened on this path.
    assert.ok(r.stdout.includes("■ RUN END — sync failed"), "the sync-failed banner must echo to the console");
    assert.equal(count(log, "■ RUN END — sync failed"), 1, "the sync-failed banner appends to the log exactly once");
    assert.equal(readdirSync(join(h.dir, ".sandcastle", "logs")).filter((f) => /^afk-\d/.test(f)).length, 0, "a failed-sync run rotates nothing (#233 R4 — evidence stays in the log)");
  } finally {
    h.cleanup();
  }
});

test("#186 e2e: a drifted runner (no startup pair) degrades to the pre-#186 behavior — no banners, no hang, rc preserved", () => {
  const h = harness({ exit: "0", noPair: true });
  try {
    const r = h.run();
    assert.equal(r.status, 0, `the launcher must not hang or fail without the pair; stderr: ${r.stderr}`);
    const log = h.archive();   // #233: exit 0 rotates — the report lives in the archive
    assert.ok(!log.includes("▶ ITERATION"), "no tail was started — no banners may appear");
    assert.ok(!log.includes("raw run log:"), "no pair → no pointer line");
    assert.ok(log.includes("■ RUN END"), "the deterministic floor (run-end report) still appends");
    // R2 (#253), filtered (#263): with no tail to stop, the sinks echo all
    // the same — the report's signal lands once; the rotation pointer is
    // log-only now (its console echo was dropped with the R2 byte-parity).
    assert.ok(r.stdout.includes("■ RUN END"), "the report echoes to the console even without a tail");
    assert.equal(count(r.stdout, "■ RUN END"), 1, "the report echoes exactly once");
    assert.ok(!r.stdout.includes("◀ previous run archived to"), "the rotation pointer is log-only (#263)");
    assertNoOrphanTail(h.dir);
  } finally {
    h.cleanup();
  }
});

test("#186 e2e: child failure without a wall — banners land, pointer names the log, rc 1 preserved", () => {
  const h = harness({ exit: "1" });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    const log = h.afklog();
    assert.ok(log.includes("✓ ISSUE #186 : live banners reach the human log (tracker)"), `banners land even on a failed run:\n${log}`);
    assert.ok(log.includes(`raw run log: tail -F ${LOGPATH}`));
    // R2 (#253), filtered (#263): the console still carries the failed-but-
    // synced run's signals (banners from the tail, the report echoed at run
    // end; failed runs rotate nothing, so no pointer on either sink). The
    // catch-all finish line (#263 signal 4) closes the run on stdout.
    assert.ok(r.stdout.includes("▶ ISSUE #186 : live banners reach the human log (tracker)"));
    assert.equal(count(r.stdout, "■ RUN END"), 1, "the report echoes exactly once on the failed path");
    assert.ok(!r.stdout.includes("◀ previous run archived to"), "a failed run rotates nothing — no pointer anywhere");
    assert.ok(r.stdout.includes("AFK run finished — exit 1 (details: .sandcastle/logs/afk.log)"), "the one-line finish signal closes a failed run (#263 — the old warn line's replacement)");
    assert.equal(readdirSync(join(h.dir, ".sandcastle", "logs")).filter((f) => /^afk-\d/.test(f)).length, 0, "a failed run rotates nothing (#233 R4 — evidence stays in the log)");
    assertNoOrphanTail(h.dir);
  } finally {
    h.cleanup();
  }
});

// --- #193: the launcher-scoped title map ------------------------------------
// The banner title comes from the tracker, not the model: bin/afk.sh
// best-effort fetches the ready-for-agent queue into
// .sandcastle/logs/titles.tsv at launch (bounded watchdog, the
// afkreport_gh_state pattern) and every decorator site loads it at BEGIN. A
// gh hiccup must never block or fail the launch — the fallback is the
// decorator's truncation path.

test("#193 e2e: the launcher writes the title map at launch and the banners carry the tracker's titles", () => {
  const h = harness({ exit: "0" });
  try {
    const r = h.run();
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const mapPath = join(h.dir, ".sandcastle", "logs", "titles.tsv");
    assert.ok(existsSync(mapPath), "the launch-scoped map file must exist after the fetch");
    assert.equal(readFileSync(mapPath, "utf8"), "186\tlive banners reach the human log (tracker)\n187\tlate banners still arrive live\n",
      "the map is the gh queue's number\\ttitle lines");
    const log = h.archive();   // #233: exit 0 rotates — banners live in the archive
    assert.ok(log.includes("▶ ISSUE #186 : live banners reach the human log (tracker)"), `map hit renders the tracker title:\n${log}`);
  } finally {
    h.cleanup();
  }
});

test("#193 e2e: a failing gh never blocks or fails the launch — fallback banners, no map file", () => {
  const h = harness({ exit: "0", ghMode: "fail" });
  try {
    const r = h.run();
    assert.equal(r.status, 0, "a failed fetch must not fail the launch");
    assert.equal(existsSync(join(h.dir, ".sandcastle", "logs", "titles.tsv")), false, "a failed fetch leaves no map behind");
    const log = h.archive();   // #233: exit 0 rotates — banners live in the archive
    assert.ok(log.includes("▶ ISSUE #186 : live banners reach the human log [title unresolved]"),
      `fallback: the model title, truncated, with the note:\n${log}`);
    assert.ok(log.includes("✓ ISSUE #186 : [title unresolved]"), `fallback close banner carries the note alone:\n${log}`);
    assert.ok(!log.includes("AFK▶"), "raw markers never leak into the human log");
  } finally {
    h.cleanup();
  }
});

test("#193 e2e: a HUNG gh cannot wedge the launch — the watchdog kills it, the run proceeds", () => {
  const h = harness({ exit: "0", ghMode: "hang", ghTimeout: "1" }); // a 1s watchdog keeps the suite fast — the mechanism is identical
  try {
    const r = h.run();
    assert.equal(r.status, 0, "the bounded fetch must time out, not hang the launch");
    assert.equal(existsSync(join(h.dir, ".sandcastle", "logs", "titles.tsv")), false, "the killed fetch leaves no map");
  } finally {
    h.cleanup();
  }
});

// --- #253 R3 + #263: live arrival on the FILTERED console -------------------
// The reporter-confirmed stall ("the console truly went quiet while the run
// continued in the log") gets an async-spawn case: the stub prints the
// startup pair, then SLEEPS (the run is in flight), then writes a late
// section. Under #263 the console admits only the signals, so what is
// pinned, exactly:
//   - console arrival DURING the run: the pick signal is observed on the
//     launcher's stdout <80% of the stub's post-launch sleep after the ONE
//     launch line (printed before the child spawns — the stub cannot have
//     exited before launch+sleep, so the signal provably arrived while the
//     run was still going);
//   - the late section's pick (#187) followed live through the tail chain —
//     after the first pick, and only a genuinely following tail can surface
//     it (the file is the tail's sole source);
//   - signal parity: every admitted signal on the console is in the log and
//     the report lands once per sink; the log-only firehose never appears.
// Not pinned (timing that cannot be asserted portably): sub-line ordering of
// tee/awk stages and the exact flush latency of the pipe chain — the 80%-of-
// sleep bound is the portable, deterministic form of "the console was live".
test("#253+#263 e2e: signals reach the filtered console WHILE the run is in flight, log keeps every byte (async spawn)", async () => {
  const h = harness({ pairDelay: "5", exit: "0", late: true });
  try {
    const proc = h.runAsync();
    let stdout = "";
    let stderr = "";
    const seen = new Map(); // needle → first-arrival epoch ms
    const LAUNCH = "AFK run starting (image sandcastle:fixture-afk)";   // the ONE launch line — printed before the child spawns, the in-flight reference
    const MARKERS = [LAUNCH, "▶ ISSUE #186", "✓ ISSUE #186", "▶ ISSUE #187"];
    const mark = () => {
      for (const n of MARKERS) if (!seen.has(n) && stdout.includes(n)) seen.set(n, Date.now());
    };
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (d) => { stdout += d; mark(); });
    proc.stderr.on("data", (d) => { stderr += d; });
    const exitCode = await new Promise((resolve2, reject) => {
      proc.on("error", reject);
      proc.on("close", (c) => resolve2(c));
    });
    assert.equal(exitCode, 0, `launcher must exit with the child's code; stderr: ${stderr}`);
    // The launch line and the pick signal were observed, and the pick
    // arrived while the stub was still inside its post-launch sleep (the
    // stub sleeps 5s before writing the late section and exiting — it
    // cannot exit before launch+5s). An arrival ≥ the full sleep would mean
    // the console was fed post-run, the exact stall this pins.
    for (const n of [LAUNCH, "▶ ISSUE #186"])
      assert.ok(seen.has(n), `console never carried ${n}; stdout:\n${stdout}\nstderr:\n${stderr}`);
    const inFlightMs = seen.get("▶ ISSUE #186") - seen.get(LAUNCH);
    assert.ok(inFlightMs >= 0 && inFlightMs < 5000 * 0.8,
      `pick signal observed ${inFlightMs}ms after the launch line — the stub stays in flight for 5000ms, so this looks like post-run flush, not live arrival`);
    // The late section — written only after the sleep — followed live too:
    // the second pick can only come through the tail chain, and it came
    // after the first (ordering is also the proof it was not replayed
    // history).
    assert.ok(seen.has("▶ ISSUE #187"), `console never carried the late pick; stdout:\n${stdout}`);
    assert.ok(seen.get("▶ ISSUE #187") > seen.get("▶ ISSUE #186"), "the late pick must follow the first");
    // Signal parity, final state: the archive is the log's transcript. The
    // console carries the four signals only; the log keeps every banner,
    // the report once; no fallback noise anywhere.
    const log = h.archive();
    for (const signal of ["▶ ISSUE #186 : live banners reach the human log (tracker)", "✓ ISSUE #186 : live banners reach the human log (tracker)", "▶ ISSUE #187 : late banners still arrive live", "■ RUN END"])
      assert.ok(log.includes(signal) && stdout.includes(signal), `signal must land in BOTH sinks: ${signal}`);
    assert.equal(count(log, "■ RUN END"), 1, "report once in the log (stub commits nothing — the attribution-unavailable wording, fine)");
    assert.equal(count(stdout, "■ RUN END"), 1, "report once on the console");
    for (const logOnly of ["▶ ITERATION", "■ QUEUE DRAINED", "raw run log: tail -F", "agent branch:", "STUB-SLEEPING", "◀ previous run archived to"])
      assert.ok(!stdout.includes(logOnly), `log-only firehose reached the console: ${logOnly}`);
    assert.match(h.afklog(), /^◀ previous run archived to afk-\d{8}-\d{6}\.log at /m, "the fresh log holds the pointer (log-only, #263)");
    assert.ok(!log.includes("[title unresolved]"), "no fallback noise in the log");
    assertNoOrphanTail(h.dir);
  } finally {
    h.cleanup();
  }
});

// --- #266: the fused-record stall -------------------------------------------
// The #253 case used newline-terminated stub writes, so the record boundary
// awk actually waits on was invisible: the runner's file logger appends the
// model's streamed prose raw, the markers land as the head of one giant
// UNTERMINATED line, and POSIX awk in a PIPE cannot emit a record until its
// terminating newline — the ▶ ISSUE banner stalled until end of turn while
// the log (and console) showed only the meaningless signal. The launcher's
// file tail now carries the #266 byte-window re-chunker, so the pin is:
//   - the pick banner crosses WHILE the run is in flight (the stub writes
//     the fused pick after the pair and stays in flight for fusedDelay
//     more seconds — an arrival past 80% of that window would be post-run
//     flush, the exact reporter-confirmed stall);
//   - the close marker, FUSED into the pick's line mid-record, follows live;
//   - exactly one banner per marker in every sink (the record's late
//     newline must not double-render), tracker title carried, fused
//     remainder dropped, and the tail still live afterwards (the fused
//     section's heartbeat decorates).
test("#266 e2e: a fused (unterminated) marker renders its banner WHILE the run is in flight, exactly once (async spawn)", async () => {
  const h = harness({ pairDelay: "0.5", exit: "0", fused: true, fusedDelay: "3" });
  try {
    const proc = h.runAsync();
    let stdout = "";
    let stderr = "";
    const seen = new Map(); // needle → first-arrival epoch ms
    const LAUNCH = "AFK run starting (image sandcastle:fixture-afk)";
    const PICK = "▶ ISSUE #188 : fused-marker banner lands live (tracker)";
    const CLOSE = "✓ ISSUE #188 : fused-marker banner lands live (tracker)";
    const MARKERS = [LAUNCH, PICK, CLOSE];
    const mark = () => {
      for (const n of MARKERS) if (!seen.has(n) && stdout.includes(n)) seen.set(n, Date.now());
    };
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (d) => { stdout += d; mark(); });
    proc.stderr.on("data", (d) => { stderr += d; });
    const exitCode = await new Promise((resolve2, reject) => {
      proc.on("error", reject);
      proc.on("close", (c) => resolve2(c));
    });
    assert.equal(exitCode, 0, `launcher must exit with the child's code; stderr: ${stderr}`);
    for (const n of [LAUNCH, PICK, CLOSE])
      assert.ok(seen.has(n), `console never carried ${n}; stdout:\n${stdout}\nstderr:\n${stderr}`);
    // In-flight pick: the stub writes the fused pick ~pairDelay after the
    // launch line, then sleeps fusedDelay more seconds — it cannot exit
    // before pairDelay+fusedDelay. An arrival past 80% of that window would
    // mean the banner was fed post-run: the stall class.
    const pickMs = seen.get(PICK) - seen.get(LAUNCH);
    assert.ok(pickMs >= 0 && pickMs < (0.5 + 3) * 1000 * 0.8,
      `fused pick observed ${pickMs}ms after the launch line — the stub stays in flight, so this looks like post-run flush, not live arrival`);
    // The fused close: written mid-record after the pick's sleep, while the
    // stub is still running — it must follow the pick (and not queue behind
    // the run's end).
    const closeMs = seen.get(CLOSE) - seen.get(LAUNCH);
    assert.ok(closeMs > pickMs, "the fused close must follow the pick");
    assert.ok(closeMs < (0.5 + 3 + 1) * 1000, `fused close observed ${closeMs}ms after launch — past the stub's earliest exit, looks like end-of-turn flush`);
    // Final state: the archive is the log's transcript. Exactly one banner
    // per marker (the record's late newline must not double-render), the
    // tracker title carried, the fused prose dropped.
    const log = h.archive();
    assert.equal(count(log, "▶ ISSUE #188"), 1, "exactly one pick banner in the log");
    assert.equal(count(log, "✓ ISSUE #188"), 1, "exactly one close banner in the log — no double render");
    assert.equal(count(stdout, PICK), 1, "exactly one pick signal on the console");
    assert.equal(count(stdout, CLOSE), 1, "exactly one close signal on the console");
    assert.ok(!log.includes("[title unresolved]"), "the tracker title is carried, no fallback noise");
    assert.ok(!log.includes("prose continues and then"), "the fused remainder stays dropped — select admits banners only");
    assert.ok(log.includes("▶ ITERATION 2/3"), "the tail stays live after the cut — the fused section's heartbeat decorates");
    assertNoOrphanTail(h.dir);
  } finally {
    h.cleanup();
  }
});
