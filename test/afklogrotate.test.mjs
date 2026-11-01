// Seam: the AFK human-log rotation (#233) — bin/lib/afklogrotate.sh, sourced
// by bin/afk.sh and called right after the run-end report appends (its
// console view is the filtered echo, #263), gated on the child's exit 0. A
// successful run moves the finished
// decorated log to a timestamped archive (keep-last-10 pruning) and leaves a
// one-line pointer, so no launch starts against a previous run's transcript;
// failure paths rotate nothing (the launcher's RC gate owns that). Everything
// here is exercisable offline: fixture log dirs under tmp, PATH stubs for the
// failure injection (a failing mv/rm, a frozen date — the same stub-shadows-
// the-host pattern test/afkreport.test.mjs uses for gh), and a real `tail -F`
// for the held-tail acceptance check.
//
// Contract pinned hardest: rotation is evidence-safe. The archive is
// byte-identical to the finished log, the pointer line is the log's entire
// remaining content, the prune never touches anything outside afk-*.log, and
// every failure degrades to a warning — afklogrotate_run returns 0 no matter
// what, because the launcher's exit code must keep reflecting the run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const MODULE = resolve(import.meta.dirname, "..", "bin", "lib", "afklogrotate.sh");

// The fixture transcript mirrors the real log's shape: launcher header, a
// decorated banner line, the run-end report.
const RUN_CONTENT = [
  "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
  "▶ AFK RUN — image sandcastle:fixture",
  "▶ ISSUE #233 : rotate afk.log at successful run end",
  "■ RUN END — 1 issue(s) closed",
  "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
  "",
].join("\n");

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), "afklogrotate-"));
  const logs = join(dir, "logs");
  mkdirSync(logs, { recursive: true });
  return { dir, logs };
}

// Run a snippet with the module sourced. `stub` is an optional dir prepended
// to PATH (shadowing the host's date/mv/rm for deterministic failure and
// collision injection).
function run(dir, script, { stub = null } = {}) {
  const env = { ...process.env };
  if (stub) env.PATH = `${stub}:${process.env.PATH}`;
  return spawnSync(
    "bash",
    ["-c", `set -euo pipefail\nwarn() { printf '%s\\n' "WARNING: $*" >&2; }\nsource ${JSON.stringify(MODULE)}\n${script}`],
    { cwd: dir, encoding: "utf8", env },
  );
}

// A `date` stub frozen at one second: the archive timestamp is deterministic
// (collision tests), while the pointer's date keeps the real format.
function makeDateStub() {
  const dir = mkdtempSync(join(tmpdir(), "afklogrotate-date-"));
  writeFileSync(
    join(dir, "date"),
    [
      "#!/bin/sh",
      'case "$1" in',
      '  +%Y%m%d-%H%M%S) printf "%s\\n" "20260101-120000" ;;',
      '  *) printf "%s\\n" "2026-01-01T12:00:00+0000" ;;',
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return dir;
}

const makeFailStub = (name) => {
  const dir = mkdtempSync(join(tmpdir(), `afklogrotate-${name}-`));
  writeFileSync(join(dir, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  return dir;
};

const POINTER_RE = /^◀ previous run archived to (afk-\d{8}-\d{6}(?:-\d+)?\.log) at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4}$/m;

test("#233 rotate: the finished log moves to a timestamped archive, byte-identical, and the pointer line replaces it", () => {
  const { dir, logs } = makeDir();
  try {
    writeFileSync(join(logs, "afk.log"), RUN_CONTENT);
    const r = run(dir, "afklogrotate_rotate logs/afk.log");
    assert.equal(r.status, 0, r.stderr);
    const archive = r.stdout.trim();
    assert.match(archive, /^logs\/afk-\d{8}-\d{6}\.log$/, "the archive must be a fixed-width timestamp afk-<ts>.log next to the log");
    assert.ok(existsSync(join(dir, archive)), "the archive must exist");
    assert.equal(readFileSync(join(dir, archive), "utf8"), RUN_CONTENT, "the archive must hold the finished run's transcript byte-identical");
    const log = readFileSync(join(logs, "afk.log"), "utf8");
    assert.equal(log.split("\n").length, 2, "the log must be exactly one pointer line + newline");
    const m = log.match(POINTER_RE);
    assert.ok(m, `the pointer line must name the archive and the rotation time:\n${log}`);
    assert.equal(m[1], archive.split("/").pop(), "the pointer must name the actual archive (basename)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#233 rotate: a missing or empty log is a no-op — no archive, no pointer (acceptance: missing/empty no-ops)", () => {
  for (const shape of ["missing", "empty"]) {
    const { dir, logs } = makeDir();
    try {
      if (shape === "empty") writeFileSync(join(logs, "afk.log"), "");
      const r = run(dir, "afklogrotate_rotate logs/afk.log");
      assert.equal(r.status, 0, `${shape}: rc must stay 0 (${r.stderr})`);
      assert.equal(r.stdout, "", `${shape}: nothing to archive, nothing printed`);
      assert.equal(readdirSync(logs).length, shape === "empty" ? 1 : 0, `${shape}: no archive appears`);
      if (shape === "empty") assert.equal(readFileSync(join(logs, "afk.log"), "utf8"), "", "an empty log is left as-is, no pointer noise");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("#233 rotate: a same-second collision suffixes rather than clobbers (afk-<ts>-2.log)", () => {
  const { dir, logs } = makeDir();
  const stub = makeDateStub();
  try {
    // Two rotations inside the stub's frozen second — the accepted concurrent-
    // runs mode. The first takes the base name, the second must not clobber it.
    writeFileSync(join(logs, "afk.log"), "first run\n");
    const r1 = run(dir, "afklogrotate_rotate logs/afk.log", { stub });
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r1.stdout.trim(), "logs/afk-20260101-120000.log");
    writeFileSync(join(logs, "afk.log"), "second run\n");
    const r2 = run(dir, "afklogrotate_rotate logs/afk.log", { stub });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout.trim(), "logs/afk-20260101-120000-2.log", "the collision must be suffixed, never clobbered");
    assert.equal(readFileSync(join(logs, "afk-20260101-120000.log"), "utf8"), "first run\n", "the first archive survives");
    assert.equal(readFileSync(join(logs, "afk-20260101-120000-2.log"), "utf8"), "second run\n");
    // A pre-existing target collides the same way.
    writeFileSync(join(logs, "afk.log"), "third run\n");
    const r3 = run(dir, "afklogrotate_rotate logs/afk.log", { stub });
    assert.equal(r3.status, 0, r3.stderr);
    assert.equal(r3.stdout.trim(), "logs/afk-20260101-120000-3.log");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stub, { recursive: true, force: true });
  }
});

test("#233 rotate: a failed mv warns, returns non-zero, and the log keeps the finished run's content (evidence)", () => {
  const { dir, logs } = makeDir();
  const stub = makeFailStub("mv");
  try {
    writeFileSync(join(logs, "afk.log"), RUN_CONTENT);
    const r = run(dir, "afklogrotate_rotate logs/afk.log || echo rc=$?", { stub });
    assert.ok(r.stderr.includes("WARNING:") && r.stderr.includes("could not archive"), `the failure must warn with the named repair:\n${r.stderr}`);
    assert.ok(r.stdout.includes("rc=1"), "rotate must return non-zero for the caller to decide");
    assert.equal(readFileSync(join(logs, "afk.log"), "utf8"), RUN_CONTENT, "the log is untouched — no half-rotation");
    assert.equal(readdirSync(logs).filter((f) => f !== "afk.log").length, 0, "no archive is created");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stub, { recursive: true, force: true });
  }
});

test("#233 prune: the 10 most recent afk-*.log archives survive; an 11th rotation removes the oldest (acceptance boundary)", () => {
  const { dir, logs } = makeDir();
  try {
    for (let i = 1; i <= 11; i++) {
      writeFileSync(join(logs, `afk-20260101-1200${String(i).padStart(2, "0")}.log`), `archive ${i}\n`);
    }
    const r = run(dir, "afklogrotate_prune logs");
    assert.equal(r.status, 0, r.stderr);
    const left = readdirSync(logs).sort();
    assert.equal(left.length, 10, "exactly 10 archives remain");
    assert.equal(left[0], "afk-20260101-120002.log", "the oldest archive is gone (name order = age order)");
    assert.equal(left[9], "afk-20260101-120011.log", "the newest archive survives");
    // Fewer than keep → a no-op that must not delete anything.
    const r2 = run(dir, "afklogrotate_prune logs");
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(readdirSync(logs).length, 10, "a second prune at the boundary deletes nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#233 prune: the pattern is scoped to afk-*.log ONLY — afk.log, main-*.log, titles.tsv and captures never match", () => {
  const { dir, logs } = makeDir();
  try {
    for (let i = 1; i <= 12; i++) {
      writeFileSync(join(logs, `afk-20260101-1200${String(i).padStart(2, "0")}.log`), `archive ${i}\n`);
    }
    writeFileSync(join(logs, "afk.log"), "the current log\n");
    writeFileSync(join(logs, "main-sandcastle-20261031-120000.log"), "the runner's per-run record\n");
    writeFileSync(join(logs, "titles.tsv"), "186\ttracker title\n");
    writeFileSync(join(logs, "main-afk.log"), "a hypothetical per-run log that must survive\n");
    const r = run(dir, "afklogrotate_prune logs");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(logs, "afk.log"), "utf8"), "the current log\n", "afk.log has no dash — never a prune target");
    assert.equal(readFileSync(join(logs, "main-sandcastle-20261031-120000.log"), "utf8"), "the runner's per-run record\n");
    assert.equal(readFileSync(join(logs, "titles.tsv"), "utf8"), "186\ttracker title\n");
    assert.equal(readFileSync(join(logs, "main-afk.log"), "utf8"), "a hypothetical per-run log that must survive\n");
    assert.equal(readdirSync(logs).filter((f) => f.startsWith("afk-2")).length, 10, "only the archives were pruned");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#233 prune: an explicit keep is honored (and an empty dir is a no-op)", () => {
  const { dir, logs } = makeDir();
  try {
    for (let i = 1; i <= 5; i++) {
      writeFileSync(join(logs, `afk-20260101-1200${i}.log`), `archive ${i}\n`);
    }
    const r = run(dir, "afklogrotate_prune logs 2");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readdirSync(logs).sort(), ["afk-20260101-12004.log", "afk-20260101-12005.log"], "keep=2 keeps the two newest");
    const empty = makeDir();
    try {
      const r2 = run(empty.dir, "afklogrotate_prune logs");
      assert.equal(r2.status, 0, r2.stderr);
      assert.equal(readdirSync(empty.logs).length, 0, "no archives → nothing to do");
    } finally {
      rmSync(empty.dir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#233 prune: a delete failure warns and returns non-zero — never a crash", () => {
  const { dir, logs } = makeDir();
  const stub = makeFailStub("rm");
  try {
    for (let i = 1; i <= 11; i++) {
      writeFileSync(join(logs, `afk-20260101-1200${String(i).padStart(2, "0")}.log`), `archive ${i}\n`);
    }
    const r = run(dir, "afklogrotate_prune logs || echo rc=$?", { stub });
    assert.ok(r.stderr.includes("WARNING:") && r.stderr.includes("could not prune"), `the failure must warn:\n${r.stderr}`);
    assert.ok(r.stdout.includes("rc=1"), "prune must return non-zero for the caller to decide");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stub, { recursive: true, force: true });
  }
});

test("#233 run: the launcher entry never fails — rotate/prune failures degrade to warnings (rc 0)", () => {
  const { dir, logs } = makeDir();
  const stub = makeFailStub("rm");
  try {
    // A log to rotate (rotate succeeds) + enough archives to force a failing
    // prune: run() must still return 0 — the run's exit code reflects the run.
    for (let i = 1; i <= 11; i++) {
      writeFileSync(join(logs, `afk-20260101-1200${String(i).padStart(2, "0")}.log`), `archive ${i}\n`);
    }
    writeFileSync(join(logs, "afk.log"), RUN_CONTENT);
    const r = run(dir, "afklogrotate_run logs/afk.log; echo rc=$?", { stub });
    assert.ok(r.stdout.includes("rc=0"), `afklogrotate_run must never fail the launcher:\n${r.stdout} ${r.stderr}`);
    assert.ok(r.stderr.includes("could not prune"), "the prune failure still warns");
    const log = readFileSync(join(logs, "afk.log"), "utf8");
    assert.match(log, POINTER_RE, "the rotation itself succeeded — the pointer line is in place");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stub, { recursive: true, force: true });
  }
});

test("#233 acceptance: a tail -F held across a rotation shows the pointer line appear, without re-pointing", () => {
  const { dir, logs } = makeDir();
  try {
    // The human's habit (#179): tail -F afk.log, held from mid-run past the
    // rotation. -F follows by name, so the rename+recreate must surface the
    // pointer line in the held tail's output (POSIX rename semantics).
    writeFileSync(join(logs, "afk.log"), RUN_CONTENT);
    const script = [
      "set -u",
      "cd logs",
      "tail -F -n +1 -- afk.log > tail.out 2>&1 &",
      "tpid=$!",
      "sleep 0.4",
      `source ${JSON.stringify(MODULE)}`,
      "warn() { printf '%s\\n' \"WARNING: $*\" >&2; }",
      "afklogrotate_rotate afk.log >/dev/null",
      "for i in $(seq 1 30); do",
      '  grep -q "◀ previous run archived" tail.out && break',
      "  sleep 0.2",
      "done",
      "kill $tpid 2>/dev/null || true",
      "wait $tpid 2>/dev/null || true",
      "cat tail.out",
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { cwd: dir, encoding: "utf8", timeout: 20000 });
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout;
    assert.ok(out.includes("▶ AFK RUN — image sandcastle:fixture"), "the held tail saw the finished run's content first");
    assert.ok(out.includes("■ RUN END"), "the held tail saw the run-end report");
    assert.match(out, /◀ previous run archived to afk-\d{8}-\d{6}\.log at /, "the pointer line reached the held tail — rotation is observable without re-pointing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
