// Seam: bin/lib/afksync.sh (issue #162; #158 option c) — the AFK run's
// failed-sync recovery guide. The upstream runner's branch strategy is
// merge-to-head; when the sync merge onto main fails, @ai-hero/sandcastle
// throws a (FiberFailure) SyncError with git's REAL stderr swallowed, and
// the run dies in a ~40-line uncaught-exception wall whose embedded retry
// runbook breaks on a mid-merge state (MERGE_HEAD set → `git branch -D`
// refuses; a blind retry compounds the state). Recovery was manual branch
// surgery with no diagnosis.
//
// This module answers the wall with a humane recovery guide instead. The
// contract (guide, not auto-repair): afksync_scan matches the sync-failure
// signature in a captured-stderr file and yields the preserved branch name
// (rc 1 for anything else — a missing file, a different failure, or a
// signature line with no parseable branch, so the launcher degrades to a
// short pointer line instead of a wrong guide); afksync_guide prints to
// STDERR only (the wall is already on stderr — the guide must be the last
// thing on screen next to it), tailors step 0's verdict to the caller's
// MERGE_HEAD bit, branches step 2 on git's real complaint (conflict / dirty
// tree / lock, with the only-when-no-git-process-runs warning), pins the
// ordering (the preserved branch is deleted ONLY after the merge lands),
// and points the human at #158 with the evidence the root-cause diagnosis
// still needs. The launcher (bin/lib/tpl/afk.sh.tpl) drops the exec so
// there IS a post-run moment, preserves the child's exit code exactly, and
// passes interrupts through quietly (130/143 — Ctrl-C is not a failure to
// explain).
//
// Catches: scanner fidelity against the VERBATIM incident wall from #158
// (match + branch extraction, both occurrences, loose inner parse), the
// degradation paths (missing capture file, non-sync failure shapes, a
// reworded signature, a signature with no branch), guide content (step 0
// both wordings, the branch interpolated, the after-the-merge-lands
// ordering, the #158 pointer, no auto-delete in the module's own actions),
// stderr-only emission, and the launcher wiring pinned statically (tpl
// sources the lib, drops the exec, preserves the exit code, passes
// interrupts through, and the ship-step writer + shipped-files manifest
// stay in lockstep — the #161 lesson).
//
// Misses: real upstream behavior (the fixture is the incident's actual
// output; a future upstream reword degrades to the pointer line by design),
// the live tee-drain race (bounded wait, then proceed with what landed),
// and the actual merge (the human performs it — that is the diagnostic
// gold, git's real stderr finally on screen).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "afksync.sh");
const AWKLOG = resolve(import.meta.dirname, "..", "bin", "lib", "afklog.awk");
const REPORT = resolve(import.meta.dirname, "..", "bin", "lib", "afkreport.sh");   // #181: sourced right after afksync
const AFKLOGROTATE = resolve(import.meta.dirname, "..", "bin", "lib", "afklogrotate.sh"); // #233: sourced right after afkreport
const TPL = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "afk.sh.tpl");
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const MANIFEST = resolve(import.meta.dirname, "..", "bin", "lib", "shipmanifest.sh");
const AFKSLICE = resolve(import.meta.dirname, "..", "bin", "lib", "afkslice.sh");
const COMMITTED_LAUNCHER = resolve(import.meta.dirname, "..", "bin", "afk.sh");

// #170: the launcher tail carries the afksync source-or-die guard, whose
// missing-module refusal sentence now lives in bin/lib/sentences.sh (the one
// owner). Expand the __SENT_<NAME>__ placeholders exactly the way the render
// does — source the table, never hardcode the text here.
const SENTENCE_VALUES = (() => {
  const r = spawnSync(
    "bash",
    ["-c", 'set -eu\nsource "$1"\nshift\nfor kv in "${SENTENCE_ARGS[@]}"; do printf \'%s\\n\' "$kv"; done', "table", resolve(import.meta.dirname, "..", "bin", "lib", "sentences.sh")],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `sourcing bin/lib/sentences.sh failed: ${r.stderr}`);
  const m = {};
  for (const kv of r.stdout.split("\n").filter(Boolean)) {
    const eq = kv.indexOf("=");
    m[kv.slice(0, eq)] = kv.slice(eq + 1);
  }
  return m;
})();

// The verbatim incident wall from #158 (trimmed to the load-bearing lines —
// the stack frames carry no signal; the signature and the embedded runbook
// do). This is the shape the scanner must survive, including the message
// appearing TWICE (top-level + nested in the FiberFailure dump).
const INCIDENT_WALL = [
  "Worktree removed (no uncommitted changes)",
  "node:internal/modules/run_main:107",
  "    triggerUncaughtException(",
  "    ^",
  "",
  "SyncError: Merge of 'sandcastle/20261021-120510-f63f43' onto 'main' failed. The temporary branch 'sandcastle/20261021-120510-f63f43' has been preserved. To retry: git merge sandcastle/20261021-120510-f63f43, then clean up: git branch -D sandcastle/20261021-120510-f63f43",
  "    at catch (/Users/davidharris/run-pi-in-colima/node_modules/@ai-hero/sandcastle/dist/chunk-VOG34SRF.js:26060:25)",
  "  name: '(FiberFailure) SyncError',",
  "  Symbol(effect/Runtime/FiberFailure): Symbol(effect/Runtime/FiberFailure),",
  "    _tag: 'Fail',",
  "    error: SyncError: Merge of 'sandcastle/20261021-120510-f63f43' onto 'main' failed. The temporary branch 'sandcastle/20261021-120510-f63f43' has been preserved. To retry: git merge sandcastle/20261021-120510-f63f43, then clean up: git branch -D sandcastle/20261021-120510-f63f43",
  "        at catch (/Users/davidharris/run-pi-in-colima/node_modules/@ai-hero/sandcastle/dist/chunk-VOG34SRF.js:26060:25)",
  "      _tag: 'SyncError'",
  "}",
  "",
  "Node.js v26.7.0",
  "",
].join("\n");

function run(script) {
  const full = ["set -euo pipefail", `source ${JSON.stringify(LIB)}`, script].join("\n");
  return spawnSync("bash", ["-c", full], { encoding: "utf8" });
}

function withCapture(body) {
  const dir = mkdtempSync(join(tmpdir(), "afksync-test-"));
  const f = join(dir, "stderr.cap");
  writeFileSync(f, body);
  return { f, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("scan matches the verbatim #158 incident wall and extracts the preserved branch", () => {
  const { f, cleanup } = withCapture(INCIDENT_WALL);
  try {
    const r = run(`afksync_scan ${JSON.stringify(f)}`);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "sandcastle/20261021-120510-f63f43\n");
  } finally {
    cleanup();
  }
});

test("scan matches a minimal one-line signature too (no wall around it)", () => {
  const { f, cleanup } = withCapture(
    "SyncError: Merge of 'sandcastle/20260101-000000-abcdef' onto 'main' failed.\n"
  );
  try {
    const r = run(`afksync_scan ${JSON.stringify(f)}`);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "sandcastle/20260101-000000-abcdef\n");
  } finally {
    cleanup();
  }
});

test("scan degrades on a missing capture file", () => {
  const r = run("afksync_scan /nonexistent/afksync/nope.cap");
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
});

test("scan degrades on a non-sync failure (the short-pointer path, not a wrong guide)", () => {
  const { f, cleanup } = withCapture("Error: Cannot find module '.sandcastle/main.mts'\n    at ...\n");
  try {
    const r = run(`afksync_scan ${JSON.stringify(f)}`);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
  } finally {
    cleanup();
  }
});

test("scan degrades on an empty capture (a lost stderr tail must not fabricate a guide)", () => {
  const { f, cleanup } = withCapture("");
  try {
    const r = run(`afksync_scan ${JSON.stringify(f)}`);
    assert.equal(r.status, 1);
  } finally {
    cleanup();
  }
});

test("scan degrades when the signature line carries no parseable branch (upstream reworded)", () => {
  const { f, cleanup } = withCapture("SyncError: Merge failed for an unknown reason.\n");
  try {
    const r = run(`afksync_scan ${JSON.stringify(f)}`);
    assert.equal(r.status, 1);
  } finally {
    cleanup();
  }
});

test("guide: clean state (MID=0) — step 0 says clean, branch interpolated, order pinned", () => {
  const r = run("afksync_guide sandcastle/20261021-120510-f63f43 0");
  assert.equal(r.status, 0);
  const out = r.stderr;
  assert.equal(r.stdout, "", "the guide is stderr-only — stdout stays clean for status tokens");
  assert.match(out, /your work is safe on the preserved branch/);
  assert.match(out, /Nothing has been deleted/);
  assert.match(out, /Preserved branch: sandcastle\/20261021-120510-f63f43/);
  assert.match(out, /git rev-parse -q --verify MERGE_HEAD/);
  assert.match(out, /Clean — no half-done merge/);
  assert.match(out, /git merge sandcastle\/20261021-120510-f63f43/);
  assert.match(out, /git branch -D sandcastle\/20261021-120510-f63f43/);
  assert.match(out, /#158/);
  assert.match(out, /index\.lock/);
  assert.match(out, /no git process is running/);
  // Ordering pin: delete only AFTER the merge has landed; merge BEFORE delete.
  assert.ok(
    out.indexOf("once the merge has landed") < out.indexOf("git branch -D"),
    "the delete instruction must come after the once-the-merge-has-landed condition"
  );
  assert.ok(
    out.indexOf("git merge sandcastle/") < out.indexOf("git branch -D"),
    "the merge instruction must precede the delete instruction"
  );
});

test("guide: mid-merge state (MID=1) — step 0 demands finish-or-abort first (the state the upstream runbook breaks on)", () => {
  const r = run("afksync_guide sandcastle/20261021-120510-f63f43 1");
  assert.equal(r.status, 0);
  const out = r.stderr;
  assert.match(out, /It IS mid-merge/);
  assert.match(out, /git merge --abort/);
  assert.match(out, /FIRST/);
  assert.doesNotMatch(out, /Clean — no half-done merge/);
});

test("guide: mid-merge verdict appears BEFORE step 1 (check first, then merge)", () => {
  const r = run("afksync_guide sandcastle/x 1");
  const out = r.stderr;
  assert.ok(
    out.indexOf("It IS mid-merge") < out.indexOf("git merge sandcastle/x"),
    "step 0's verdict must precede step 1's merge"
  );
});

test("module's own actions: no git invocation, no delete, no retry — guide, not auto-repair", () => {
  const src = readFileSync(LIB, "utf8");
  assert.doesNotMatch(src, /^\s*(git branch -D|git merge |git rev-parse )/m, "the module never RUNS git");
  assert.doesNotMatch(src, /rm -[rf]/, "the module never deletes");
});

test("#255: the launch-time title fetch requests the same superset the pick query sees (--limit 100; gh's silent default is 30)", () => {
  for (const [name, path] of [["the committed launcher", COMMITTED_LAUNCHER], ["the launcher template", TPL]]) {
    const src = readFileSync(path, "utf8");
    assert.match(
      src,
      /gh issue list --state open --label ready-for-agent --limit 100 --json number,title/,
      `${name}: afklog_fetch_titles caps explicitly at 100 — without --limit gh silently caps at 30, and beyond that every banner outside the truncated map degrades to [title unresolved] even though the mechanism works`,
    );
    assert.doesNotMatch(
      src,
      /gh issue list --state open --label ready-for-agent --json number,title/,
      `${name}: no bare uncapped fetch remains`,
    );
  }
});

test("launcher wiring: tpl sources the lib, dropped the exec, preserves the exit code, passes interrupts through", () => {
  const tpl = readFileSync(TPL, "utf8");
  assert.match(tpl, /source bin\/lib\/afksync\.sh/, "the launcher must source the recovery module");
  assert.doesNotMatch(tpl, /^exec npx /m, "the exec must be gone — there must be a post-run moment (#162)");
  assert.match(tpl, /npx --yes tsx \.sandcastle\/main\.mts/, "the run itself is unchanged");
  assert.match(tpl, /2> >\(tee -a "\$ERRCAP"/, "stderr is teed to the capture file (the decorator may follow in the chain — #179)");
  assert.match(tpl, /> >\(tee -a "\$ERRCAP"/, "stdout is captured too — the incident transcript never established which fd the wall lands on");
  assert.match(tpl, /awk \$AFKLOG_AWK_W -v titlemap="\$AFKLOG_TITLEMAP" -f "\$AFKLOG_AWK"/, "both chains run the run-log decorator with the tracker title map (#179, #193) — raw capture first, decorated terminal/log last; the -W resolution keeps the chains live on mawk (#253)");
  assert.match(tpl, /awk \$AFKLOG_AWK_W -v mode=select -v titlemap="\$AFKLOG_TITLEMAP" -f "\$AFKLOG_AWK"/, "the select-mode tail loads the map too (#193) — same flush resolution (#253)");
  // #263: the mode=console stage closes every console-feeding stream — both
  // child chains, the per-run-log tail, and the post-run sink echo — always
  // with the same AFKLOG_AWK_W flush resolution (code-inspection pin of the
  // mawk-buffering guard; every placement carries it).
  assert.match(tpl, /awk \$AFKLOG_AWK_W -v mode=console -f "\$AFKLOG_AWK"/, "the console filter stage (#263) is wired with the same flush resolution");
  assert.equal((tpl.match(/-v mode=console/g) ?? []).length, 4, "exactly four console stages: stdout chain, stderr chain, per-run-log tail, sink echo");
  assert.match(tpl, /AFKLOG_AWK_W=""\nif awk -W interactive 'BEGIN\{exit 0\}' <\/dev\/null 2>\/dev\/null; then/, "the launch resolves the awk flush behavior before anything streams — mawk holds pipe output until EOF even with fflush() (#253)");
  assert.match(tpl, /afklog_fetch_titles "\$AFKLOG_TITLEMAP"/, "the map is fetched at launch (best-effort, watchdog-bounded) — the decorator's BEGIN reads it");
  assert.match(tpl, /RC=\$\?/, "the child's exit code is captured");
  assert.match(tpl, /exit "\$RC"/, "the child's exit code is preserved exactly");
  assert.match(tpl, /"\$RC" -eq 130 \|\| "\$RC" -eq 143/, "interrupts pass through quietly");
  // The scan must NOT be gated on a non-zero exit: upstream printing the wall
  // and exiting 0 would otherwise be a silent-dead-feature mode.
  assert.match(tpl, /SYNC_BRANCH="\$\(afksync_scan "\$ERRCAP"\)"/);
  assert.doesNotMatch(tpl, /-ne 0 \; then\s*\n\s*if SYNC_BRANCH/, "the scan must not sit inside a non-zero-exit gate");
  assert.match(tpl, /afksync_guide "\$SYNC_BRANCH" "\$MID" "\$AFKLOG"/, "a match prints the guide — the full text appends to the human log, the console keeps the 1-line header (#263)");
  assert.match(tpl, /git rev-parse -q --verify MERGE_HEAD/, "the mid-merge bit is computed live by the launcher");
  assert.match(tpl, /AFK run finished — exit \$RC \(details: \$AFKLOG\)/, "a non-sync failure gets the one-line finish signal (#263 — the only catch-all console line, printed only when RC≠0)");
  // #262: the prior run's refusal record resolves at launch — after the base
  // pin (the host branch is known) and the header write (the log exists),
  // before the start line (the note is about the PRIOR run). Fail-open.
  assert.match(tpl, /_recnote="\$\(afkreport_reconcile "\$AFKREPORT_HOSTBRANCH" "\$AFKLOG"\)" \|\| true/, "the reconciliation note is wired, best-effort (#262)");
  assert.ok(tpl.indexOf("afkreport_reconcile") > tpl.indexOf("afkreport_pin_base"), "the reconciliation runs after the base pin (#262)");
  assert.ok(tpl.indexOf("afkreport_reconcile") < tpl.indexOf("AFK run starting"), "the note precedes the start line — it is about the prior run (#262)");
  assert.match(tpl, /captured run output kept at \$ERRCAP/, "a match KEEPS the capture and names it — evidence, not litter");
  assert.match(tpl, /rm -rf "\$AFKSYNC_WORK"/, "the capture dir is cleaned up when nothing matched");
  // Ordering: interrupt passthrough BEFORE the scan; cleanup BEFORE the pointer line.
  assert.ok(tpl.indexOf("-eq 130") < tpl.indexOf("afksync_scan"), "interrupts must skip the scan");
  // #218 defense-in-depth (the pre-#218 provision victim class): the runtime-
  // module check rides the __SENT_RUN_TO_PROVISION__ placeholder — a hand-copy
  // of the sentence value reds refusaltable's no-hand-copies scan.
  assert.match(
    tpl,
    /\[\[ -f \.sandcastle\/afklock\.mjs && -f \.sandcastle\/afksync\.mjs \]\] \|\| die "AFK runtime modules missing \(\.sandcastle\/afklock\.mjs \/ \.sandcastle\/afksync\.mjs\) — __SENT_RUN_TO_PROVISION__"/,
    "the #218 runtime-module die must be pinned in the tpl (placeholder form)",
  );
});

test("committed launcher carries the same tail (regenerated, not hand-edited)", () => {
  const committed = readFileSync(COMMITTED_LAUNCHER, "utf8");
  const tpl = readFileSync(TPL, "utf8");
  const tplTail = tpl.slice(tpl.indexOf("source bin/lib/afksync.sh"));
  const committedTail = committed.slice(committed.indexOf("source bin/lib/afksync.sh"));
  // The tpl's __PROVIDER_KEY_NAMES__ placeholder is elsewhere in the file;
  // the tail (from the source line on) must be byte-identical after render.
  // The #170 sentence table feeds the __SENT_*__ placeholder in the tail's
  // own source-or-die guard.
  const rendered = tplTail
    .replaceAll("__PROVIDER_KEY_NAMES__", "GREENPT_API_KEY TENSORX_API_KEY")
    .replace(/__(SENT_[A-Z0-9_]+)__/g, (_, n) => SENTENCE_VALUES[n]);
  assert.equal(committedTail, rendered);
  // #218 T4: the runtime-module die rides the COMMITTED launcher too, with the
  // sentence EXPANDED from the table (never hand-copied here either).
  assert.ok(
    committed.includes(`[[ -f .sandcastle/afklock.mjs && -f .sandcastle/afksync.mjs ]] || die "AFK runtime modules missing (.sandcastle/afklock.mjs / .sandcastle/afksync.mjs) — ${SENTENCE_VALUES.SENT_RUN_TO_PROVISION}"`),
    "the committed launcher must carry the #218 runtime-module die (expanded sentence)",
  );
});

test("manifest + writer in lockstep (the #161 lesson): the list IS the writer now (#152 C1)", () => {
  // Pre-C1 this pinned the afksync entry AND its cp line as a hand-held pair;
  // the ship step now iterates the one list in bin/lib/shipmanifest.sh, so
  // the pair is structurally one thing. The pin: afksync is in the module's
  // list (the defined-once pin in shippedmanifest.test.mjs checks the whole
  // set) and afkslice's ship step is the module call.
  const manifest = readFileSync(MANIFEST, "utf8");
  assert.match(manifest, /"bin\/lib\/afksync\.sh"/, "the shipped set must list the module");
  const slice = readFileSync(AFKSLICE, "utf8");
  assert.match(slice, /shipmanifest_ship "\$SCRIPT_DIR"/, "the ship step must write the set via the module (a manifest entry without a writer is structurally impossible now)");
});

// --- end-to-end failure path, docker-free ----------------------------------------
// The advisor review's load-bearing ask: the launcher tail (drain → scan →
// guide/pointer → exit-code preservation) must be exercised as BEHAVIOR, not
// just pinned statically. No docker is needed: the committed launcher is run
// for real, but only its tail — sliced from the `source bin/lib/afksync.sh`
// line to EOF — with a preamble supplying the head's helpers, a stubbed npx
// that emits a chosen wall to a chosen fd and exits with a chosen code, and
// (optionally) a real git repo with MERGE_HEAD set for the mid-merge verdict.
// The slice comes from the COMMITTED launcher's actual bytes, so there is no
// fixture drift: the committed-launcher byte-equality test above plus this
// harness together pin the tpl, the committed file, and the behavior.

const { execSync } = await import("node:child_process");

function launcherTail() {
  const src = readFileSync(COMMITTED_LAUNCHER, "utf8");
  const at = src.indexOf("source bin/lib/afksync.sh");
  assert.ok(at > 0, "committed launcher must carry the recovery tail");
  return src.slice(at);
}

function failureHarness({ wall, code, fd = 2, midMerge = false }) {
  const dir = mkdtempSync(join(tmpdir(), "afksync-e2e-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  mkdirSync(join(dir, "tmp"), { recursive: true });   // TMPDIR for the launcher's mktemp — captures land inside the fixture, not the host /tmp
  copyFileSync(LIB, join(dir, "bin", "lib", "afksync.sh"));
  // #179: the launcher tail now pipes both streams through the decorator —
  // the fixture must ship what the tail uses, or the launcher's own
  // missing-module die fires before the behavior under test runs.
  copyFileSync(AWKLOG, join(dir, "bin", "lib", "afklog.awk"));
  // #181: same for the run-end report module — sourced right after afksync.
  copyFileSync(REPORT, join(dir, "bin", "lib", "afkreport.sh"));
  // #233: same for the log-rotation module — sourced right after afkreport.
  copyFileSync(AFKLOGROTATE, join(dir, "bin", "lib", "afklogrotate.sh"));
  // The tail now carries the #158 launch preflight — every fixture must be a
  // launch-safe clone (clean git repo). The mid-merge case sets MERGE_HEAD
  // AFTER the clean init: at launch that clone is correctly REFUSED by the
  // preflight (asserted below); the guide's step-0 mid-merge branch stays
  // unit-pinned on afksync_guide directly.
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  if (midMerge) {
    execSync("git rev-parse HEAD > \"$(git rev-parse --git-path MERGE_HEAD)\"", { cwd: dir, stdio: "ignore" });
  }
  const stub = [
    "#!/usr/bin/env bash",
    wall ? `printf '%s\\n' "$AFKSYNC_STUB_WALL" >&${fd}` : ":",
    `exit "$AFKSYNC_STUB_CODE"`,
    "",
  ].join("\n");
  writeFileSync(join(dir, "stub", "npx"), stub);
  chmodSync(join(dir, "stub", "npx"), 0o755);
  const script = [
    "set -euo pipefail",
    'G=""; Y=""; R=""; O=""',
    'info() { printf \'%s\\n\' "$*"; }',
    'warn() { printf \'%s\\n\' "$*" >&2; }',
    'die()  { printf \'%s\\n\' "$*" >&2; exit 1; }',
    "ARGS=()",
    'IMG="sandcastle:fixture-afk"',   // #179: the run header names the image; the head normally computes it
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
          AFKSYNC_STUB_WALL: INCIDENT_WALL,
          AFKSYNC_STUB_CODE: String(code),
          PATH: `${join(dir, "stub")}:${process.env.PATH}`,
          TMPDIR: join(dir, "tmp"), // captures land INSIDE the fixture, not the host /tmp
        },
      }),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function keptCaptures(dir) {
  const tmp = join(dir, "tmp");
  if (!existsSync(tmp)) return [];
  return readdirSync(tmp).filter((n) => n.startsWith("afksync."));
}

test("e2e: wall + exit 1 → the guide appends to the human log, the console keeps the 1-line header, capture kept and named, rc preserved", () => {
  const h = failureHarness({ wall: true, code: 1 });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    // #263: the console keeps only the guide's header (plus the filtered
    // sync-failed banner echo); the full guide appends to the human log.
    assert.match(r.stderr, /The AFK run's automatic sync back onto main failed — your work is safe on the preserved branch/);
    assert.match(r.stdout, /■ RUN END — sync failed/, "the sink echo's console view stays signal-shaped (#263) — the launcher-side echo prints on stdout");
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the guide BODY is log-only now (#263) — the console shows the header 1-liner");
    const log = readFileSync(join(h.dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.match(log, /Preserved branch: sandcastle\/20261021-120510-f63f43/);
    assert.match(log, /git merge sandcastle\/20261021-120510-f63f43/);
    assert.match(log, /once the merge has landed/);
    assert.match(r.stderr, /captured run output kept at .+\/capture/);
    assert.ok(keptCaptures(h.dir).length === 1, "exactly one capture dir is kept");
    assert.ok(existsSync(join(h.dir, "tmp", keptCaptures(h.dir)[0], "capture")), "the capture file itself survives");
    assert.ok(existsSync(join(h.dir, "tmp", keptCaptures(h.dir)[0], "capture")) && readFileSync(join(h.dir, "tmp", keptCaptures(h.dir)[0], "capture"), "utf8").includes("SyncError: Merge of"), "the capture carries the wall");
  } finally {
    h.cleanup();
  }
});

test("e2e: wall + exit 0 → the guide still lands (the scan is not gated on failure — no silent-dead mode; header on console, body in the log)", () => {
  const h = failureHarness({ wall: true, code: 0 });
  try {
    const r = h.run();
    assert.equal(r.status, 0);
    assert.match(r.stderr, /The AFK run's automatic sync back onto main failed/);
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the guide body is log-only (#263)");
    const log = readFileSync(join(h.dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.match(log, /Preserved branch: sandcastle\/20261021-120510-f63f43/);
  } finally {
    h.cleanup();
  }
});

test("e2e: wall + exit 130 → quiet passthrough, no guide, rc 130 preserved", () => {
  const h = failureHarness({ wall: true, code: 130 });
  try {
    const r = h.run();
    assert.equal(r.status, 130);
    assert.ok(!r.stderr.includes("Preserved branch"), "Ctrl-C is not a failure to explain");
    assert.ok(keptCaptures(h.dir).length === 0, "the capture dir is cleaned up on interrupt");
  } finally {
    h.cleanup();
  }
});

test("e2e: no wall + exit 1 → the single pointer line, no invented guide, rc 1 preserved", () => {
  const h = failureHarness({ wall: false, code: 1 });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    // #263: the old short pointer line became the one-line finish signal on
    // STDOUT (info, not warn) — the only catch-all console line, RC≠0 only.
    assert.match(r.stdout, /AFK run finished — exit 1 \(details: \.sandcastle\/logs\/afk\.log\)/);
    assert.ok(!r.stderr.includes("Preserved branch"), "no guide for a non-sync failure");
    assert.ok(keptCaptures(h.dir).length === 0, "the capture dir is cleaned up when nothing matched");
  } finally {
    h.cleanup();
  }
});

test("e2e: MERGE_HEAD at launch → the preflight refuses BEFORE the run (the guide's step-0 mid-merge branch stays unit-pinned)", () => {
  const h = failureHarness({ wall: true, code: 1, midMerge: true });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /merge is already in progress/);
    assert.match(r.stderr, /git merge --abort/);
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the run never happened — no wall, no guide");
  } finally {
    h.cleanup();
  }
});

test("e2e: dirty clone at launch → the preflight refuses BEFORE the run (the #158 root cause, end to end)", () => {
  const h = failureHarness({ wall: true, code: 1 });
  // tracked + committed, THEN modified: --untracked-files=no must ignore
  // untracked scratch (pinned above) — the refusal is for real tracked edits.
  writeFileSync(join(h.dir, "tracked.txt"), "committed work\n");
  execSync("git add tracked.txt && git -c user.email=t@t -c user.name=t commit -q -m work", { cwd: h.dir, stdio: "ignore" });
  writeFileSync(join(h.dir, "tracked.txt"), "in-flight work\n");
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /uncommitted changes/);
    assert.match(r.stderr, /commit or stash/);
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the run never happened — nothing to strand");
  } finally {
    h.cleanup();
  }
});

test("e2e: wall on STDOUT (fd uncertainty belt) → scan still catches it (guide: header on console, body in the log)", () => {
  const h = failureHarness({ wall: true, code: 1, fd: 1 });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /The AFK run's automatic sync back onto main failed/);
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the guide body is log-only (#263)");
    const log = readFileSync(join(h.dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.match(log, /Preserved branch: sandcastle\/20261021-120510-f63f43/);
  } finally {
    h.cleanup();
  }
});

// --- #158 sync preflight -----------------------------------------------------
// The root cause of the SyncError wall was the HOST CLONE'S STATE at sync
// time (uncommitted changes; the reflog showed the user committing the
// in-flight work 28 minutes after the crash, after which the same merge
// succeeded by hand). afksync_preflight refuses to launch on exactly the
// states that make the end-of-run sync merge refuse blind. Each case builds
// a REAL temp git repo in the accused state — no fixtures, git itself is
// the oracle for what each state looks like.

function preflightRun(repoDir) {
  // die is caller-provided (the launcher's); the harness provides its own so
  // the refusal is observable: exit 9 + the message on stderr.
  return run(
    [
      'die() { printf "REFUSAL: %s\\n" "$*" >&2; exit 9; }',
      `cd ${JSON.stringify(repoDir)}`,
      "afksync_preflight",
    ].join("\n")
  );
}

function withRepo(state) {
  const dir = mkdtempSync(join(tmpdir(), "afksync-pf-"));
  const g = (args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.email", "pf@test"]);
  g(["config", "user.name", "pf"]);
  writeFileSync(join(dir, "tracked.txt"), "one\n");
  g(["add", "tracked.txt"]);
  g(["commit", "-q", "-m", "seed"]);
  if (state === "dirty") writeFileSync(join(dir, "tracked.txt"), "one\ntwo\n");
  if (state === "mid-merge") writeFileSync(join(dir, ".git", "MERGE_HEAD"), g(["rev-parse", "HEAD"]).stdout);
  if (state === "auto-merge") g(["update-ref", "AUTO_MERGE", "HEAD"]);
  if (state === "lock") writeFileSync(join(dir, g(["rev-parse", "--git-path", "index.lock"]).stdout.trim()), "");
  if (state === "detached") g(["checkout", "-q", "--detach"]);
  if (state === "untracked") writeFileSync(join(dir, "scratch.txt"), "untracked\n");
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("preflight passes a clean clone (rc 0, silent)", () => {
  const h = withRepo("clean");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 0);
    assert.equal(r.stderr, "");
  } finally {
    h.cleanup();
  }
});

test("preflight refuses a dirty clone with the named repair (the #158 root-cause case)", () => {
  const h = withRepo("dirty");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /REFUSAL: uncommitted changes/);
    assert.match(r.stderr, /commit or stash/);
  } finally {
    h.cleanup();
  }
});

test("preflight refuses untracked-only changes too — but untracked files are exempt", () => {
  const h = withRepo("untracked");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 0, "untracked scratch must NOT refuse — --untracked-files=no is the precision the work order pinned");
  } finally {
    h.cleanup();
  }
});

test("preflight refuses a mid-merge clone (MERGE_HEAD set)", () => {
  const h = withRepo("mid-merge");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /merge is already in progress/);
    assert.match(r.stderr, /git merge --abort/);
  } finally {
    h.cleanup();
  }
});

test("preflight refuses on AUTO_MERGE too", () => {
  const h = withRepo("auto-merge");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /merge is already in progress/);
  } finally {
    h.cleanup();
  }
});

test("preflight refuses a stale index.lock with the only-when-no-git-process warning", () => {
  const h = withRepo("lock");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /index\.lock exists/);
    assert.match(r.stderr, /no git process is running/);
  } finally {
    h.cleanup();
  }
});

test("preflight refuses a detached HEAD", () => {
  const h = withRepo("detached");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /detached HEAD/);
    assert.match(r.stderr, /git checkout/);
  } finally {
    h.cleanup();
  }
});

test("preflight refuses a non-repository directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "afksync-pf-norepo-"));
  try {
    const r = preflightRun(dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /not a git repository/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#158: the launcher sources the module once, at preflight, before the run", () => {
  const tpl = readFileSync(TPL, "utf8");
  const sourceAt = tpl.indexOf("source bin/lib/afksync.sh");
  const pfAt = tpl.indexOf("afksync_preflight");
  const runAt = tpl.indexOf("npx --yes tsx .sandcastle/main.mts");
  assert.ok(sourceAt !== -1 && pfAt !== -1 && runAt !== -1);
  assert.ok(pfAt > sourceAt, "the preflight call must follow the source");
  assert.ok(pfAt < runAt, "the preflight must run BEFORE the run — launch-time, not post-mortem");
  assert.equal(tpl.split("source bin/lib/afksync.sh").length - 1, 1, "exactly one source site");
});

// --- #189 CLI mode: the runner shares ONE preflight definition -----------------
// .sandcastle/main.mts execs `bash bin/lib/afksync.sh --preflight` before
// run() (#189): the direct-main.mts hole from the 2026-10-22 21:20 incident
// was exactly that the launcher's preflight never ran. The contract: the CLI
// answers with the SAME named repairs the sourced function gives the
// launcher — as exit codes (0 = launch-safe, non-zero = the named repair on
// stderr) — so launcher and runner cannot drift apart. The same withRepo
// states from the sourced-matrix above are the oracle; git itself decides
// what each state looks like.

function cliPreflight(repoDir) {
  return spawnSync("bash", [LIB, "--preflight"], { cwd: repoDir, encoding: "utf8" });
}

const CLI_CASES = [
  { state: "clean", expect: 0, why: "a clean clone is launch-safe" },
  { state: "untracked", expect: 0, why: "untracked scratch stays exempt in CLI mode too" },
  { state: "dirty", expect: 1, text: [/uncommitted changes/, /commit or stash/] },
  { state: "mid-merge", expect: 1, text: [/merge is already in progress/, /git merge --abort/] },
  { state: "auto-merge", expect: 1, text: [/merge is already in progress/] },
  { state: "lock", expect: 1, text: [/index\.lock exists/, /no git process is running/] },
  { state: "detached", expect: 1, text: [/detached HEAD/, /git checkout/] },
];

for (const c of CLI_CASES) {
  test(`cli --preflight (${c.state}): ${c.expect === 0 ? "exit 0" : "named repair, exit 1"} — ${c.why}`, () => {
    const h = withRepo(c.state);
    try {
      const r = cliPreflight(h.dir);
      assert.equal(r.status, c.expect, `stderr was: ${r.stderr}`);
      if (c.expect === 0) {
        assert.equal(r.stderr, "", "launch-safe must be silent — the refusal text is the non-zero channel");
      } else {
        for (const re of c.text) assert.match(r.stderr, re, `stderr was: ${r.stderr}`);
        assert.equal(r.stdout, "", "refusals are stderr-only");
      }
    } finally {
      h.cleanup();
    }
  });
}

test("cli --preflight (non-repo): exit 1 with the named repair", () => {
  const dir = mkdtempSync(join(tmpdir(), "afksync-cli-norepo-"));
  try {
    const r = cliPreflight(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not a git repository/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli: any other argv (or no argv) refuses with the usage — a bare exec must never read as launch-safe", () => {
  const noArgs = spawnSync("bash", [LIB], { encoding: "utf8" });
  assert.equal(noArgs.status, 1);
  assert.match(noArgs.stderr, /usage: bash bin\/lib\/afksync\.sh --preflight/);
  assert.match(noArgs.stderr, /re-run it/);
  const badArg = spawnSync("bash", [LIB, "--preflight-extra"], { encoding: "utf8" });
  assert.equal(badArg.status, 1);
  assert.match(badArg.stderr, /usage: bash bin\/lib\/afksync\.sh --preflight/);
});

test("sourcing the module still defines the CLI function but never dispatches it (the launcher's contract)", () => {
  const r = run('[[ "$(type -t afksync_cli)" == "function" ]]');
  assert.equal(r.status, 0, "the CLI dispatch must exist as a function after source");
  assert.equal(r.stderr, "", "sourcing must not exec anything — the launcher calls the functions itself");
});
