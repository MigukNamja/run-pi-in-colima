import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const MODULE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afklogrotate.sh");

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

function run(dir, script, { stub = null } = {}) {
  const env = { ...process.env };
  if (stub) env.PATH = `${stub}:${process.env.PATH}`;
  return spawnSync(
    "bash",
    ["-c", `set -euo pipefail\nwarn() { printf '%s\\n' "WARNING: $*" >&2; }\nsource ${JSON.stringify(MODULE)}\n${script}`],
    { cwd: dir, encoding: "utf8", env },
  );
}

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

function makeArchives(logs, names) {
  const r = spawnSync(
    "bash",
    ["-c", 'd="$1"; shift; for n in "$@"; do printf "archive\\n" > "$d/$n" || exit 1; done', "archives", logs, ...names],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
}

const archiveNames = (count, pad) =>
  Array.from({ length: count }, (_, i) => `afk-20260101-1200${pad(String(i + 1))}.log`);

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
  const missing = makeDir();
  try {
    const r = run(missing.dir, "afklogrotate_rotate logs/afk.log");
    assert.equal(r.status, 0, `missing: rc must stay 0 (${r.stderr})`);
    assert.equal(r.stdout, "", "missing: nothing to archive, nothing printed");
    assert.equal(readdirSync(missing.logs).length, 0, "missing: no archive appears");
  } finally {
    rmSync(missing.dir, { recursive: true, force: true });
  }
  const empty = makeDir();
  try {
    writeFileSync(join(empty.logs, "afk.log"), "");
    const r = run(empty.dir, "afklogrotate_rotate logs/afk.log");
    assert.equal(r.status, 0, `empty: rc must stay 0 (${r.stderr})`);
    assert.equal(r.stdout, "", "empty: nothing to archive, nothing printed");
    assert.equal(readdirSync(empty.logs).length, 1, "empty: no archive appears");
    assert.equal(readFileSync(join(empty.logs, "afk.log"), "utf8"), "", "an empty log is left as-is, no pointer noise");
  } finally {
    rmSync(empty.dir, { recursive: true, force: true });
  }
});

test("#233 rotate: a same-second collision suffixes rather than clobbers (afk-<ts>-2.log)", () => {
  const { dir, logs } = makeDir();
  const stub = makeDateStub();
  try {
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
    makeArchives(logs, archiveNames(11, (n) => n.padStart(2, "0")));
    const r = run(dir, "afklogrotate_prune logs");
    assert.equal(r.status, 0, r.stderr);
    const left = readdirSync(logs).sort();
    assert.equal(left.length, 10, "exactly 10 archives remain");
    assert.equal(left[0], "afk-20260101-120002.log", "the oldest archive is gone (name order = age order)");
    assert.equal(left[9], "afk-20260101-120011.log", "the newest archive survives");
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
    makeArchives(logs, archiveNames(12, (n) => n.padStart(2, "0")));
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
    makeArchives(logs, archiveNames(5, (n) => n));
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
    makeArchives(logs, archiveNames(11, (n) => n.padStart(2, "0")));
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
    makeArchives(logs, archiveNames(11, (n) => n.padStart(2, "0")));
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
    writeFileSync(join(logs, "afk.log"), RUN_CONTENT);
    const script = [
      "set -u",
      "cd logs",
      "AW=''",
      "[[ -z \"$(awk -W interactive 'BEGIN{exit 0}' </dev/null 2>&1)\" ]] && AW='-W interactive'",
      "SB=''",
      "command -v stdbuf >/dev/null 2>&1 && SB=stdbuf || { command -v gstdbuf >/dev/null 2>&1 && SB=gstdbuf; }",
      "if [[ -n \"$SB\" ]]; then",
      "  $SB -o0 tail -F -n +1 -- afk.log 2>&1 | awk $AW '{ print; fflush() }' > tail.out 2>&1 &",
      "else",
      "  tail -F -n +1 -- afk.log 2>&1 | awk $AW '{ print; fflush() }' > tail.out 2>&1 &",
      "fi",
      "tpid=$!",
      "sleep 0.4",
      `source ${JSON.stringify(MODULE)}`,
      "warn() { printf '%s\\n' \"WARNING: $*\" >&2; }",
      "afklogrotate_rotate afk.log >/dev/null",
      "for i in $(seq 1 30); do",
      '  grep -q "◀ previous run archived" tail.out && break',
      "  sleep 0.2",
      "done",
      'kill "$tpid" 2>/dev/null || true',
      'tailpid="$(pgrep -P $$ -x tail || true)"',
      '[[ -z "$tailpid" ]] || kill "$tailpid" 2>/dev/null || true',
      'tailpid2="$(pgrep -P $$ -x stdbuf || true)"',
      '[[ -z "$tailpid2" ]] || kill "$tailpid2" 2>/dev/null || true',
      "wait 2>/dev/null || true",
      "cat tail.out",
    ].join("\n");
    const outPath = join(dir, "spawn-stdout.txt");
    const errPath = join(dir, "spawn-stderr.txt");
    const outFd = openSync(outPath, "w");
    const errFd = openSync(errPath, "w");
    let r;
    try {
      r = spawnSync("bash", ["-c", script], { cwd: dir, encoding: "utf8", timeout: 20000, stdio: ["ignore", outFd, errFd] });
    } finally {
      closeSync(outFd);
      closeSync(errFd);
    }
    r.stdout = readFileSync(outPath, "utf8");
    r.stderr = readFileSync(errPath, "utf8");
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout;
    assert.ok(out.includes("▶ AFK RUN — image sandcastle:fixture"), "the held tail saw the finished run's content first");
    assert.ok(out.includes("■ RUN END"), "the held tail saw the run-end report");
    assert.match(out, /◀ previous run archived to afk-\d{8}-\d{6}\.log at /, "the pointer line reached the held tail — rotation is observable without re-pointing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
