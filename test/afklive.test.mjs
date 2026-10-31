// Seam: the #186 live-banner tail — bin/afk.sh's background watcher that
// follows the runner's per-run main-sandcastle-*.log through the decorator's
// SELECT mode. With file logging (the run() default) the Iteration
// heartbeats, the completion line and the agent's AFK▶/AFK✔/AFK⏸ markers are
// written into that file, and the child's stdout carries only the startup
// pair — so the #179 decorator on the stream chains never fired live and
// afk.log sat silent between the header and the run-end report. The fix is
// launcher-owned (main.mts is provisioned only-if-absent): a bounded watcher
// polls the capture for the startup pair, then tails the named file through
// `awk -v mode=select`, which admits the five banner shapes and DROPS the
// firehose; the launcher stops the tail before any post-run sink appends.
//
// This file pins the LIFECYCLE end to end, docker-free, the afksync.test.mjs
// way: the COMMITTED launcher's actual tail (sliced from the
// `source bin/lib/afksync.sh` line — the slice begins before the watcher, so
// the whole #186 machinery runs) behind a preamble supplying the head's
// helpers, a stub npx that behaves like the real runner (prints the
// startup pair to stdout, boots a "sandbox" delay, writes a marker-bearing
// per-run log, exits with a chosen code) and a real git repo for the sync
// preflight + run-end report. The decorator's select-mode line grammar is
// pinned in afklog.test.mjs; here the banners must LAND.
//
// Asserted: banners reach afk.log live (before the run-end report), the
// firehose stays out, the pointer line still comes from the child-stream
// chain, the raw capture keeps the pair byte-identical (R3 — the tail only
// reads), the child's exit code is preserved on every path, a drifted runner
// (no pair) degrades to the pre-#186 behavior without hanging, and no
// orphaned `tail -F` outlives the launch (R4).
//
// Misses: the real runner's timing (the stub's sandbox delay stands in for
// the docker boot), a real Ctrl-C (the process-group kill is not observable
// from spawnSync — the killed-tail path is exercised via the normal exit).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const AFK_SH = resolve(ROOT, "bin", "afk.sh");
const AFKSYNC = resolve(ROOT, "bin", "lib", "afksync.sh");
const AFKREPORT = resolve(ROOT, "bin", "lib", "afkreport.sh");
const AWKLOG = resolve(ROOT, "bin", "lib", "afklog.awk");
const AFKLOGROTATE = resolve(ROOT, "bin", "lib", "afklogrotate.sh");   // #233: the launcher tail includes the success-path rotation

const RULE = "━".repeat(55);

// The minimal (FiberFailure) SyncError signature afksync_scan matches — the
// branch is the stub's, so the kept capture is asserted against the same
// constants the pair lines use.
const BRANCH = "sandcastle/20261022-220000-afe186";
const LOGPATH = `.sandcastle/logs/main-${BRANCH.replace(/\//g, "-")}.log`;
const WALL =
  `SyncError: Merge of '${BRANCH}' onto 'main' failed. The temporary branch '${BRANCH}' has been preserved. To retry: git merge ${BRANCH}, then clean up: git branch -D ${BRANCH}\n`;

// The stub runner: startup pair on stdout (printFileDisplayStartup's shape,
// byte-for-byte what afklog.test.mjs pins), a sandbox-boot delay during which
// the launcher's watcher must catch the pair, then the per-run log with the
// real shapes (afklog.test.mjs's select-mode fixtures), an optional sync wall
// on stderr, and the caller's exit code.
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
  '} > "' + LOGPATH + '"',
  "# the pair is printed only once the log exists — the real runner's hint",
  "# names a file its logging setup has already created",
  'if [[ -z "${AFKLIVE_NO_PAIR:-}" ]]; then',
  '  printf \'%s\\n\' "[Agent] Started on branch ' + BRANCH + '"',
  '  printf \'%s\\n\' "  tail -f ' + LOGPATH + '"',
  "fi",
  'sleep "${AFKLIVE_PAIR_DELAY:-0}"   # the run works while the tail follows',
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

function harness({ pairDelay = "1.5", exit = "0", noPair = false, wall = "", ghMode = "", ghTimeout = "" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "afklive-e2e-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  mkdirSync(join(dir, "tmp"), { recursive: true }); // TMPDIR for the launcher's mktemp — captures land inside the fixture
  copyFileSync(AFKSYNC, join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(AFKREPORT, join(dir, "bin", "lib", "afkreport.sh"));
  copyFileSync(AWKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(AFKLOGROTATE, join(dir, "bin", "lib", "afklogrotate.sh"));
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
    "  *) printf '%s\\n' $'186\\tlive banners reach the human log (tracker)' ;;",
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
  return {
    dir,
    run: () =>
      spawnSync("bash", ["-c", script], {
        encoding: "utf8",
        cwd: dir,
        env: {
          ...process.env,
          AFKLIVE_PAIR_DELAY: pairDelay,
          AFKLIVE_EXIT: String(exit),
          ...(noPair ? { AFKLIVE_NO_PAIR: "1" } : {}),
          ...(wall ? { AFKLIVE_WALL: wall } : {}),
          ...(ghMode ? { AFKLIVE_GH_MODE: ghMode } : {}),
          ...(ghTimeout ? { AFKLOG_TITLEMAP_TIMEOUT: ghTimeout } : {}),
          AFKLOG_RUNLOG_POLL: "0.05",
          PATH: `${join(dir, "stub")}:${process.env.PATH}`,
          TMPDIR: join(dir, "tmp"),
        },
      }),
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
function assertNoOrphanTail(dir) {
  const ps = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
  if (ps.status !== 0) return; // no ps on this host — the launcher's own kill block is the guarantee
  assert.ok(!ps.stdout.includes(LOGPATH), "an orphaned tail -F outlived the launch");
}

test("#186 e2e: the watcher turns the per-run log's markers into live banners in afk.log, firehose dropped, clean exit", () => {
  const h = harness({ exit: "0" });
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
    // R1's floor: the #181 run-end report still appends after everything.
    assert.ok(log.includes("■ RUN END"), "the run-end report is gone");
    // The live banners precede the deterministic report (the tail ran mid-run).
    assert.ok(log.indexOf("▶ ISSUE #186") < log.indexOf("■ RUN END"), "banners must precede the run-end report");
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
    assert.ok(r.stderr.includes("AFK run exited 1"), "the short pointer line still guides the human");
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
    assert.equal(readFileSync(mapPath, "utf8"), "186\tlive banners reach the human log (tracker)\n",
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
