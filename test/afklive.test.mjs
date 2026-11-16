import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execSync } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

function rmFixtureSync(p) {
  try {
    rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    return;
  }
}
const AFK_SH = resolve(ROOT, "bin", "afk.sh");
const AFKSYNC = resolve(ROOT, "bin", "lib", "afksync.sh");
const AFKREPORT = resolve(ROOT, "bin", "lib", "afkreport.sh");
const AWKLOG = resolve(ROOT, "bin", "lib", "afklog.awk");
const AFKMARK = resolve(ROOT, "bin", "lib", "afkmark.mjs");
const AFKLOGROTATE = resolve(ROOT, "bin", "lib", "afklogrotate.sh");

const RULE = "━".repeat(55);

const BRANCH = "sandcastle/20261022-220000-afe186";
const LOGPATH = `.sandcastle/logs/${BRANCH.replace(/[/\\:*?"<>|]/g, "-")}.log`;
const WALL =
  `SyncError: Merge of '${BRANCH}' onto 'main' failed. The temporary branch '${BRANCH}' has been preserved. To retry: git merge ${BRANCH}, then clean up: git branch -D ${BRANCH}\n`;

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
  'if [[ -n "${AFKLIVE_PAIR_DELAY:-}" ]]; then',
  '  sleep "${AFKLIVE_PAIR_DELAY}"   # an explicit delay keeps the run in flight for the in-flight timing tests',
  'else',
  '  if [[ -z "${AFKLIVE_NO_PAIR:-}" ]]; then',
  '    for _ in $(seq 1 200); do   # no explicit delay: exit once the follower has rendered the pick — evidence, not a hope-margin',
  '      [[ -f .sandcastle/logs/afk.log ]] && grep -q "▶ ISSUE #186" .sandcastle/logs/afk.log 2>/dev/null && break',
  '      sleep 0.05',
  '    done',
  '  fi',
  'fi',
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
  "    sleep 0.4   # the close sits unterminated for a full tail cycle — the stall this pins",
  "    printf '%s\\n' \"\"",
  '    printf \'%s\\n\' "Iteration 2/3"',
  '    printf \'%s\\n\' "Agent signaled completion after 2 iteration(s)."',
  "  } >> \"" + LOGPATH + "\"",
  "  sleep 0.6   # a real run keeps working after its completion line — the tail gets a read window before the R4 kill",
  "fi",
  'if [[ -n "${AFKLIVE_WALL:-}" ]]; then printf \'%s\' "$AFKLIVE_WALL" >&2; fi',
  'exit "${AFKLIVE_EXIT:-0}"',
  "",
].join("\n");

const hasBin = (bin) => spawnSync("sh", ["-c", `command -v ${bin} >/dev/null 2>&1`]).status === 0;
const HAS_SETSID = hasBin("setsid");
const HAS_PERL = hasBin("perl");
assert.ok(
  HAS_SETSID || HAS_PERL,
  "the fixture needs a process-group launcher: setsid (util-linux) or perl — macOS ships neither util-linux nor setsid, so perl is the portable choice",
);
const PERL_SETPGRP = "perl -e 'setpgrp(0,0); exec @ARGV'";
const DEFAULT_GROUP_LAUNCH = HAS_SETSID ? "setsid" : PERL_SETPGRP;
const groupLaunch = () => process.env.AFKLIVE_GROUP_LAUNCH ?? DEFAULT_GROUP_LAUNCH;

function launcherTail() {
  const src = readFileSync(AFK_SH, "utf8");
  const at = src.indexOf("source bin/lib/afksync.sh");
  assert.ok(at > 0, "committed launcher must carry the recovery tail (the #186 watcher lives inside it)");
  return src.slice(at);
}

function harness({ pairDelay = "", exit = "0", noPair = false, wall = "", ghMode = "", ghTimeout = "", late = false, fused = false, fusedDelay = "" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "afklive-e2e-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  mkdirSync(join(dir, "tmp"), { recursive: true });
  copyFileSync(AFKSYNC, join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(AFKREPORT, join(dir, "bin", "lib", "afkreport.sh")); cpSync(join(import.meta.dirname, "..", "bin", "lib", "afkreportlib"), join(dir, "bin", "lib", "afkreportlib"), { recursive: true });
  copyFileSync(AWKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(AFKLOGROTATE, join(dir, "bin", "lib", "afklogrotate.sh"));
  copyFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "afkrunlog.sh"), join(dir, "bin", "lib", "afkrunlog.sh"));
  copyFileSync(AFKMARK, join(dir, "bin", "lib", "afkmark.mjs"));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "stub", "npx"), STUB_NPX);
  chmodSync(join(dir, "stub", "npx"), 0o755);
  const GH_MODE_DEFAULT = "ok";
  writeFileSync(join(dir, "stub", "gh"), [
    "#!/usr/bin/env bash",
    'case "${AFKLIVE_GH_MODE:-' + GH_MODE_DEFAULT + '}" in',
    "  fail) exit 1 ;;",
    "  hang) sleep 30 </dev/null >/dev/null 2>&1 ;;",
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
      ...(pairDelay ? { AFKLIVE_PAIR_DELAY: pairDelay } : {}),
      AFKLIVE_EXIT: String(exit),
      ...(noPair ? { AFKLIVE_NO_PAIR: "1" } : {}),
      ...(wall ? { AFKLIVE_WALL: wall } : {}),
      ...(ghMode ? { AFKLIVE_GH_MODE: ghMode } : {}),
      ...(ghTimeout ? { AFKLOG_TITLEMAP_TIMEOUT: ghTimeout } : {}),
      ...(late ? { AFKLIVE_LATE: "1" } : {}),
      ...(fused ? { AFKLIVE_FUSED: "1", ...(fusedDelay ? { AFKLIVE_FUSED_DELAY: fusedDelay } : {}) } : {}),
      AFKRUNLOG_POLL: "0.05",
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
      TMPDIR: join(dir, "tmp"),
    }),
    script,
    guardedScript: () => {
      const shq = (s) => `'` + s.replace(/'/g, `'\\''`) + `'`;
      return `${groupLaunch()} bash -c ${shq(script)} </dev/null & lpid=$!; rc=0; wait $lpid || rc=$?; kill -- -$lpid 2>/dev/null || true; exit $rc`;
    },
    run: () => {
      const outPath = join(dir, "spawn-stdout.txt");
      const errPath = join(dir, "spawn-stderr.txt");
      const outFd = openSync(outPath, "w");
      const errFd = openSync(errPath, "w");
      let r;
      try {
        r = spawnSync("bash", ["-c", h.guardedScript()], {
          encoding: "utf8",
          cwd: dir,
          env: h.env(),
          timeout: 120000,
          stdio: ["ignore", outFd, errFd],
        });
      } finally {
        closeSync(outFd);
        closeSync(errFd);
      }
      r.stdout = readFileSync(outPath, "utf8");
      r.stderr = readFileSync(errPath, "utf8");
      return r;
    },
    runAsync: () => spawn("bash", ["-c", h.guardedScript()], { cwd: dir, env: h.env() }),
    afklog: () => readFileSync(join(dir, ".sandcastle", "logs", "afk.log"), "utf8"),
    archive: () => {
      const logs = join(dir, ".sandcastle", "logs");
      const archives = readdirSync(logs).filter((f) => /^afk-\d{8}-\d{6}(-\d+)?\.log$/.test(f)).sort();
      assert.ok(archives.length > 0, "the success path must leave a timestamped archive of the finished log");
      return readFileSync(join(logs, archives[archives.length - 1]), "utf8");
    },
    cleanup: () => rmFixtureSync(dir),
  };
  return h;
}

function keptCapture(dir) {
  const tmp = join(dir, "tmp");
  if (!existsSync(tmp)) return null;
  const hits = [];
  for (const e of execSync(`find ${JSON.stringify(tmp)} -maxdepth 2 -name capture`, { encoding: "utf8" }).trim().split("\n")) {
    if (e) hits.push(e);
  }
  return hits.length === 1 ? readFileSync(hits[0], "utf8") : null;
}

function assertNoOrphanTail(dir) {
  const hit = () => {
    const ps = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
    if (ps.status !== 0) return [];
    return ps.stdout
      .split("\n")
      .filter((l) => /(^|\/)tail /.test(l) || /(^|\/)sh -c /.test(l))
      .filter((l) => l.includes(LOGPATH));
  };
  if (hit().length > 0) {
    spawnSync("sleep", ["0.5"]);
    assert.deepEqual(hit(), [], "an orphaned tail -F outlived the launch");
  }
}

const count = (s, needle) => s.split(needle).length - 1;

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

let bannersRunCache;
function bannersRun() {
  if (bannersRunCache) return bannersRunCache;
  const h = harness({ exit: "0" });
  seedHistory(h.dir);
  const r = h.run();
  const log = h.archive();
  bannersRunCache = { h, r, log };
  return bannersRunCache;
}
after(() => {
  if (bannersRunCache) bannersRunCache.h.cleanup();
});

test(
  "#571 e2e: the fixture launcher does not need setsid — macOS ships perl, not util-linux, and the archive must land anyway",
  { skip: HAS_PERL ? false : "perl is absent on this host" },
  () => {
    const prev = process.env.AFKLIVE_GROUP_LAUNCH;
    process.env.AFKLIVE_GROUP_LAUNCH = PERL_SETPGRP;
    let h = null;
    try {
      h = harness({ exit: "0" });
      const r = h.run();
      assert.equal(r.status, 0, `the perl-setpgrp launcher must run the fixture to completion:\nstderr:\n${r.stderr}`);
      assert.match(h.archive(), /RUN END/, "the archived log is the finished run's — the rotation ran");
      assert.match(h.afklog(), /^◀ previous run archived to afk-\d{8}-\d{6}\.log at /m, "and the pointer line is the same as under setsid");
    } finally {
      if (prev === undefined) delete process.env.AFKLIVE_GROUP_LAUNCH;
      else process.env.AFKLIVE_GROUP_LAUNCH = prev;
      if (h) h.cleanup();
    }
  },
);

test("#186+#253 e2e: the successful run exits with the child's code and rotates the log to the archive pointer (#233 R4)", () => {
  const { h, r } = bannersRun();
  assert.equal(r.status, 0, `launcher must exit with the child's code; stderr: ${r.stderr}`);
  assert.match(h.afklog(), /^◀ previous run archived to afk-\d{8}-\d{6}\.log at /m, "the successful run must rotate the log to the pointer line");
});

test("#186+#253 e2e: pick, heartbeat and close banners land in the human log — the tracker title, not the model's raw marker (#193)", () => {
  const { log } = bannersRun();
  assert.ok(log.includes(`▶ ISSUE #186 : live banners reach the human log (tracker)`), `pick banner missing or title not the tracker's:\n${log}`);
  assert.ok(log.includes("▶ ITERATION 1/3"), `heartbeat banner missing:\n${log}`);
  assert.ok(log.includes("✓ ISSUE #186 : live banners reach the human log (tracker)"), `close banner missing (now tracker-titled, #193):\n${log}`);
});

test("#186+#253 e2e: the drained banner and the child-stream pointer line land in the human log, and the raw marker never renders", () => {
  const { log } = bannersRun();
  assert.ok(!log.includes("live banners reach the human log\n") || log.includes("▶ ISSUE #186 : live banners reach the human log (tracker)"), "the model's marker text must never render raw");
  assert.ok(log.includes("■ QUEUE DRAINED — agent signaled completion after 1 iteration(s)."), `drained banner missing:\n${log}`);
  assert.ok(log.includes(`raw run log: tail -F ${LOGPATH}`), `pointer line missing (child-stream chain):\n${log}`);
});

test("#186+#253 e2e: the per-run log's firehose never leaks into afk.log — prose, run header, sandbox status, bare start line", () => {
  const { log } = bannersRun();
  assert.ok(!log.includes("prose paragraph"), "a prose paragraph leaked from the per-run log into afk.log");
  assert.ok(!log.includes("--- Run started:"), "the run header leaked from the per-run log into afk.log");
  assert.ok(!log.includes("Setting up sandbox done"), "sandbox status leaked from the per-run log into afk.log");
  assert.ok(!log.includes("Agent started\n"), "the bare start line leaked from the per-run log into afk.log");
});

test("#186+#253 e2e: nothing from history replays — no historical issue numbers, no ghost iterations, no fallback artifacts", () => {
  const { log } = bannersRun();
  for (const n of ["#200", "#233"])
    assert.ok(!log.includes(n), `historical issue ${n} replayed into afk.log`);
  for (const ghost of ["▶ ITERATION 7/20", "▶ ITERATION 2/9", "after 7 iteration(s)", "after 9 iteration(s)", "dead-run prose", "[title unresolved]"])
    assert.ok(!log.includes(ghost), `replayed/fallback artifact in afk.log: ${ghost}`);
});

test("#186+#253 e2e: each banner kind appears exactly once in afk.log", () => {
  const { log } = bannersRun();
  assert.equal(count(log, "▶ ITERATION"), 1, "exactly one heartbeat banner");
  assert.equal(count(log, "■ QUEUE DRAINED"), 1, "exactly one drained banner");
  assert.equal(count(log, "▶ ISSUE #186"), 1, "exactly one pick banner");
  assert.equal(count(log, "✓ ISSUE #186"), 1, "exactly one close banner");
});

test("#186+#253 e2e: one run-end summary, no attribution banner, and the banners precede it", () => {
  const { log } = bannersRun();
  assert.equal(count(log, "■ RUN END"), 1, "exactly one run-end summary");
  assert.equal(count(log, "✔ ISSUE #186 CLOSED"), 0, "no attribution banner here — the stub commits nothing, so the report degrades to its no-commits wording");
  assert.ok(log.indexOf("▶ ISSUE #186") < log.indexOf("■ RUN END"), "banners must precede the run-end report");
});

test("#263 e2e: the console carries exactly one steady-state launch line and the three signals", () => {
  const { r } = bannersRun();
  assert.ok(r.stdout.includes("AFK run starting (image sandcastle:fixture-afk) — human log: .sandcastle/logs/afk.log"), "the ONE steady-state launch line (#263: the skip-build note, the old run-starting banner and the log pointer collapse into it)");
  for (const signal of ["▶ ISSUE #186 : live banners reach the human log (tracker)", "✓ ISSUE #186 : live banners reach the human log (tracker)", "■ RUN END"])
    assert.ok(r.stdout.includes(signal), `console is missing a signal: ${signal}`);
  assert.equal(count(r.stdout, "■ RUN END"), 1, "the report echoes to the console exactly once");
});

test("#263 e2e: the log-only firehose stays off the console, and no replayed artifact reaches it either", () => {
  const { r } = bannersRun();
  for (const logOnly of ["▶ ITERATION 1/3", "■ QUEUE DRAINED", "raw run log: tail -F", "agent branch:", "STUB-SLEEPING", "◀ previous run archived to", "prose paragraph"])
    assert.ok(!r.stdout.includes(logOnly), `log-only firehose reached the console: ${logOnly}`);
  for (const ghost of ["#200", "#233", "▶ ITERATION 7/20", "after 9 iteration(s)", "[title unresolved]"])
    assert.ok(!r.stdout.includes(ghost), `replayed/fallback artifact on the console: ${ghost}`);
});

test("#186 e2e: no orphan tail process is left behind", () => {
  const { h } = bannersRun();
  assertNoOrphanTail(h.dir);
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
    const log = h.archive();
    assert.ok(!log.includes("▶ ITERATION"), "no tail was started — no banners may appear");
    assert.ok(!log.includes("raw run log:"), "no pair → no pointer line");
    assert.ok(log.includes("■ RUN END"), "the deterministic floor (run-end report) still appends");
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


test("#193 e2e: the launcher writes the title map at launch and the banners carry the tracker's titles", () => {
  const h = harness({ exit: "0" });
  try {
    const r = h.run();
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const mapPath = join(h.dir, ".sandcastle", "logs", "titles.tsv");
    assert.ok(existsSync(mapPath), "the launch-scoped map file must exist after the fetch");
    assert.equal(readFileSync(mapPath, "utf8"), "186\tlive banners reach the human log (tracker)\n187\tlate banners still arrive live\n",
      "the map is the gh queue's number\\ttitle lines");
    const log = h.archive();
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
    const log = h.archive();
    assert.ok(log.includes("▶ ISSUE #186 : live banners reach the human log [title unresolved]"),
      `fallback: the model title, truncated, with the note:\n${log}`);
    assert.ok(log.includes("✓ ISSUE #186 : [title unresolved]"), `fallback close banner carries the note alone:\n${log}`);
    assert.ok(!log.includes("AFK▶"), "raw markers never leak into the human log");
  } finally {
    h.cleanup();
  }
});

test("#193 e2e: a HUNG gh cannot wedge the launch — the watchdog kills it, the run proceeds", () => {
  const h = harness({ exit: "0", ghMode: "hang", ghTimeout: "1" });
  try {
    const r = h.run();
    assert.equal(r.status, 0, "the bounded fetch must time out, not hang the launch");
    assert.equal(existsSync(join(h.dir, ".sandcastle", "logs", "titles.tsv")), false, "the killed fetch leaves no map");
  } finally {
    h.cleanup();
  }
});

test("#253+#263 e2e: signals reach the filtered console WHILE the run is in flight, log keeps every byte (async spawn)", async () => {
  const h = harness({ pairDelay: "2.5", exit: "0", late: true });
  try {
    const proc = h.runAsync();
    let stdout = "";
    let stderr = "";
    const seen = new Map();
    const LAUNCH = "AFK run starting (image sandcastle:fixture-afk)";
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
    for (const n of [LAUNCH, "▶ ISSUE #186"])
      assert.ok(seen.has(n), `console never carried ${n}; stdout:\n${stdout}\nstderr:\n${stderr}`);
    const inFlightMs = seen.get("▶ ISSUE #186") - seen.get(LAUNCH);
    assert.ok(inFlightMs >= 0 && inFlightMs < 2500 * 0.8,
      `pick signal observed ${inFlightMs}ms after the launch line — the stub stays in flight for 2500ms, so this looks like post-run flush, not live arrival`);
    assert.ok(seen.has("▶ ISSUE #187"), `console never carried the late pick; stdout:\n${stdout}`);
    assert.ok(seen.get("▶ ISSUE #187") > seen.get("▶ ISSUE #186"), "the late pick must follow the first");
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

test("#266 e2e: a fused (unterminated) marker renders its banner WHILE the run is in flight, exactly once (async spawn)", async () => {
  const h = harness({ pairDelay: "0.5", exit: "0", fused: true, fusedDelay: "1.5" });
  try {
    const proc = h.runAsync();
    let stdout = "";
    let stderr = "";
    const seen = new Map();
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
    const pickMs = seen.get(PICK) - seen.get(LAUNCH);
    assert.ok(pickMs >= 0 && pickMs < (0.5 + 1.5) * 1000 * 0.8,
      `fused pick observed ${pickMs}ms after the launch line — the stub stays in flight, so this looks like post-run flush, not live arrival`);
    const closeMs = seen.get(CLOSE) - seen.get(LAUNCH);
    assert.ok(closeMs > pickMs, "the fused close must follow the pick");
    assert.ok(closeMs < (0.5 + 1.5 + 0.4) * 1000, `fused close observed ${closeMs}ms after launch — past the stub's earliest exit, looks like end-of-turn flush`);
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
