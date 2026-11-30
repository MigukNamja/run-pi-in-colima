import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";;
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cpTree } from "../../../harness/lib/cptree.mjs";
const LIB = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afksync.sh");
const AWKLOG = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afklog.awk");
const REPORT = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afkreport.sh");
const AFKLOGROTATE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afklogrotate.sh");
const RUNLOG = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afkrunlog.sh");
const TPL = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "tpl", "afk.sh.tpl");
const INSTALLER = resolve(import.meta.dirname, "..", "..", "..", "bin", "init-repo.sh");
const MANIFEST = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "shipmanifest.sh");
const AFK_SHIPGATE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "afkslicelib", "shipgate.sh");
const COMMITTED_LAUNCHER = resolve(import.meta.dirname, "..", "..", "..", "bin", "afk.sh");

const SENTENCE_VALUES = (() => {
  const r = spawnSync(
    "bash",
    ["-c", 'set -eu\nsource "$1"\nshift\nfor kv in "${SENTENCE_ARGS[@]}"; do printf \'%s\\n\' "$kv"; done', "table", resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "sentences.sh")],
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
  assert.match(out, /your work is safe\./);
  assert.match(out, /Nothing has been deleted/);
  assert.match(out, /Preserved branch: sandcastle\/20261021-120510-f63f43/);
  assert.match(out, /git rev-parse -q --verify MERGE_HEAD/);
  assert.match(out, /Clean — no half-done merge/);
  assert.match(out, /git merge sandcastle\/20261021-120510-f63f43/);
  assert.match(out, /git branch -D sandcastle\/20261021-120510-f63f43/);
  assert.match(out, /#158/);
  assert.match(out, /index\.lock/);
  assert.match(out, /no git process is running/);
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

test("module's own actions: never merges, stashes, resets or deletes — the one repair it may run is dropping a stale AUTO_MERGE", () => {
  const src = readFileSync(LIB, "utf8");
  assert.doesNotMatch(src, /^\s*git (branch -D|merge |stash|reset|checkout |clean )/m, "the module never runs a merge, stash, reset, checkout or branch delete");
  assert.doesNotMatch(src, /rm -[rf]/, "the module never deletes files");
  const refWrites = src.match(/^\s*git update-ref [^\n]*/gm) ?? [];
  assert.equal(
    refWrites.length,
    1,
    `the module may write only one ref on its own — a stale AUTO_MERGE (a derived tree ref no operation needs once the tree is clean); found: ${refWrites.join(" | ")}`,
  );
  assert.match(refWrites[0], /^\s*git update-ref -d AUTO_MERGE(\s|$)/, "that one write must be the stale AUTO_MERGE deletion");
});

test("#676 the pre-night landing notice is advisory on the launch path: guarded, fail-soft, and never a refusal", () => {
  const src = readFileSync(LIB, "utf8");
  const start = src.indexOf("afksync_queue_scope_note() {");
  assert.ok(start > 0, "the notice has its own function");
  const fn = src.slice(start, src.indexOf("afksync_preflight() {", start));
  assert.match(fn, /\[\[ -f afk-run\/src\/scopenotice\.mjs \]\] \|\| return 0/, "no module, no notice — a scaffolded repo without afk-run/ stays silent");
  assert.match(fn, /scopenotice\.mjs --root \. 2>\/dev\/null\)" \|\| return 0/, "the notice's own failure is never the launch's");
  assert.doesNotMatch(fn, /\bdie\b/, "it never refuses: AFK mode has nobody at the terminal to answer");
  assert.match(fn, />&2/, "stderr is the console surface the filter admits");
  assert.match(
    src.slice(src.indexOf("afksync_preflight() {")),
    /afksync_scope_note\n  afksync_queue_scope_note\n/,
    "the preflight runs it after the branch scope note, so both advisories precede the night"
  );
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

let launcherSrcCache;
function launcherSrc() {
  launcherSrcCache ??= { tpl: readFileSync(TPL, "utf8"), runlog: readFileSync(RUNLOG, "utf8") };
  return launcherSrcCache;
}

test("launcher wiring: the tpl sources the recovery and run-capture modules and dropped the exec", () => {
  const { tpl } = launcherSrc();
  assert.match(tpl, /source bin\/lib\/afksync\.sh/, "the launcher must source the recovery module");
  assert.match(tpl, /source bin\/lib\/afkrunlog\.sh/, "the launcher must source the run-capture module (#287)");
  assert.doesNotMatch(tpl, /^exec npx /m, "the exec must be gone — there must be a post-run moment (#162)");
  assert.match(tpl, /npx --offline --no tsx \.sandcastle\/main\.mts/, "the run itself is unchanged");
});

test("launcher wiring: the run is delegated to the modules — the decorated run and the title map fetched at launch", () => {
  const { tpl } = launcherSrc();
  assert.match(tpl, /afk_run_logged "\$AFKLOG" "\$AFKLOG_AWK" "\$AFKLOG_TITLEMAP"/, "the launcher delegates the decorated run to the module (#287) — policy (titles, reconcile, exit short-circuit) stays launch-side");
  assert.match(tpl, /afklog_fetch_titles "\$AFKLOG_TITLEMAP"/, "the map is fetched at launch (best-effort, watchdog-bounded) — the decorator's BEGIN reads it");
});

test("launcher wiring: both chains tee their fd to the capture file and run the run-log decorator", () => {
  const { runlog } = launcherSrc();
  assert.match(runlog, /afkrunlog_chain\(\) \{\n  tee -a "\$AFKRUNLOG_ERRCAP"/, "the shared chain tees to the capture file (the decorator may follow in the chain — #179)");
  assert.match(runlog, /exec \{ofd\}> >\(afkrunlog_chain;[^]*exec \{efd\}> >\(afkrunlog_chain >&2/, "stdout and stderr both run the shared chain from process substitutions the launcher shell owns and waits — stdout is captured too, the incident transcript never established which fd the wall lands on");
  assert.match(runlog, /awk \$AFKRUNLOG_AWK_W -v titlemap="\$titlemap" -f "\$awkawk"/, "both chains run the run-log decorator with the tracker title map (#179, #193) — raw capture first, decorated terminal/log last; the -W resolution keeps the chains live on mawk (#253)");
  assert.match(runlog, /awk \$AFKRUNLOG_AWK_W -v mode=select -v titlemap="\$titlemap" -f "\$awkawk"/, "the select-mode tail loads the map too (#193) — same flush resolution (#253)");
});

test("launcher wiring: exactly four console stages, wired with the awk flush resolution resolved at source", () => {
  const { runlog } = launcherSrc();
  assert.match(runlog, /awk \$AFKRUNLOG_AWK_W -v mode=console -f "\$awkawk"/, "the console filter stage (#263) is wired with the same flush resolution");
  assert.equal((runlog.match(/-v mode=console/g) ?? []).length, 3, "exactly three console stages: the shared stdout/stderr chain, per-run-log tail, sink echo");
  assert.match(runlog, /AFKRUNLOG_AWK_W="\$\{AFKRUNLOG_AWK_W-\}"\nif \[\[ -z "\$AFKRUNLOG_AWK_W" \]\] && _rl_probe_err="\$\(awk -W interactive 'BEGIN\{exit 0\}' <\/dev\/null 2>&1\)" && \[\[ -z "\$_rl_probe_err" \]\]; then/, "the module resolves the awk flush behavior at source (env-overridable) — mawk holds pipe output until EOF even with fflush() (#253); the flag is adopted only when the probe is silent AND exits 0 — gawk warns on the mawk-style flag yet exits 0, and that warning must never reach the launcher's stderr (#322)");
});

test("launcher wiring: the child's exit code is captured and preserved exactly, and interrupts pass through quietly skipping the scan", () => {
  const { tpl } = launcherSrc();
  assert.match(tpl, /RC=\$\?/, "the child's exit code is captured");
  assert.match(tpl, /exit "\$RC"/, "the child's exit code is preserved exactly");
  assert.match(tpl, /"\$RC" -eq 130 \|\| "\$RC" -eq 143/, "interrupts pass through quietly");
  assert.match(tpl, /afkrunlog_cleanup/, "the signal path calls the module's cleanup (#287) — the launcher no longer rm -rf's a scratch dir it does not own");
  assert.ok(tpl.indexOf("-eq 130") < tpl.indexOf("afksync_scan"), "interrupts must skip the scan");
});

test("launcher wiring: the recovery scan sits outside any exit gate, its match prints the guide and keeps the capture", () => {
  const { tpl, runlog } = launcherSrc();
  assert.match(tpl, /SYNC_BRANCH="\$\(afksync_scan "\$ERRCAP"\)"/);
  assert.doesNotMatch(tpl, /-ne 0 \; then\s*\n\s*if SYNC_BRANCH/, "the scan must not sit inside a non-zero-exit gate");
  assert.match(tpl, /afksync_guide "\$SYNC_BRANCH" "\$MID" "\$AFKLOG"/, "a match prints the guide — the full text appends to the human log, the console keeps the 1-line header (#263)");
  assert.match(tpl, /captured run output kept at \$ERRCAP/, "a match KEEPS the capture and names it — evidence, not litter");
  assert.match(runlog, /rm -rf "\$AFKRUNLOG_WORK"/, "the capture dir is cleaned up when nothing matched (#287: the module owns the scratch dir)");
});

test("launcher wiring: the mid-merge bit is computed live and a non-sync failure gets the one-line finish signal", () => {
  const { tpl } = launcherSrc();
  assert.match(tpl, /git rev-parse -q --verify MERGE_HEAD/, "the mid-merge bit is computed live by the launcher");
  assert.match(tpl, /AFK run finished — exit \$RC \(details: \$AFKLOG\)/, "a non-sync failure gets the one-line finish signal (#263 — the only catch-all console line, printed only when RC≠0)");
});

test("launcher wiring: the reconciliation note is wired best-effort, ordered after the base pin and before the start line", () => {
  const { tpl } = launcherSrc();
  assert.match(tpl, /_recnote="\$\(afkreport_reconcile "\$AFKREPORT_HOSTBRANCH" "\$AFKLOG"\)" \|\| true/, "the reconciliation note is wired, best-effort (#262)");
  assert.ok(tpl.indexOf("afkreport_reconcile") > tpl.indexOf("afkreport_pin_base"), "the reconciliation runs after the base pin (#262)");
  assert.ok(tpl.indexOf("afkreport_reconcile") < tpl.indexOf("AFK run starting"), "the note precedes the start line — it is about the prior run (#262)");
});

test("launcher wiring: the #218 runtime-module die is pinned in the tpl (placeholder form)", () => {
  const { tpl } = launcherSrc();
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
  const rendered = tplTail
    .replaceAll("__PROVIDER_KEY_NAMES__", "GREENPT_API_KEY TENSORX_API_KEY")
    .replace(/__(SENT_[A-Z0-9_]+)__/g, (_, n) => SENTENCE_VALUES[n]);
  assert.equal(committedTail, rendered);
  assert.ok(
    committed.includes(`[[ -f .sandcastle/afklock.mjs && -f .sandcastle/afksync.mjs ]] || die "AFK runtime modules missing (.sandcastle/afklock.mjs / .sandcastle/afksync.mjs) — ${SENTENCE_VALUES.SENT_RUN_TO_PROVISION}"`),
    "the committed launcher must carry the #218 runtime-module die (expanded sentence)",
  );
});

test("manifest + writer in lockstep (the #161 lesson): the list IS the writer now (#152 C1)", () => {
  const manifest = readFileSync(MANIFEST, "utf8");
  assert.match(manifest, /"bin\/lib\/afksync\.sh"/, "the shipped set must list the module");
  const slice = readFileSync(AFK_SHIPGATE, "utf8");
  assert.match(slice, /shipmanifest_ship "\$SCRIPT_DIR"/, "the ship step must write the set via the module (a manifest entry without a writer is structurally impossible now)");
});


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
  mkdirSync(join(dir, "tmp"), { recursive: true });
  copyFileSync(LIB, join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(AWKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(REPORT, join(dir, "bin", "lib", "afkreport.sh")); cpTree(join(import.meta.dirname, "..", "..", "..", "bin", "lib", "afkreportlib"), join(dir, "bin", "lib", "afkreportlib"), { recursive: true });
  copyFileSync(AFKLOGROTATE, join(dir, "bin", "lib", "afklogrotate.sh"));
  copyFileSync(RUNLOG, join(dir, "bin", "lib", "afkrunlog.sh"));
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
  chmodSync(join(dir, "stub", "npx"), 0o755); spawnSync("bash", ["-c", "mkdir -p node_modules/.bin && printf '#!/bin/sh\\n' > node_modules/.bin/tsx && chmod +x node_modules/.bin/tsx"], { cwd: dir });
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
          AFKSYNC_STUB_WALL: INCIDENT_WALL,
          AFKSYNC_STUB_CODE: String(code),
          PATH: `${join(dir, "stub")}:${process.env.PATH}`,
          TMPDIR: join(dir, "tmp"),
        },
      }),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function keptCaptures(dir) {
  const tmp = join(dir, "tmp");
  if (!existsSync(tmp)) return [];
  return readdirSync(tmp).filter((n) => n.startsWith("afkrunlog."));
}

test("e2e: wall + exit 1 → the guide appends to the human log, the console keeps the 1-line header, capture kept and named, rc preserved", () => {
  const h = failureHarness({ wall: true, code: 1 });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /The AFK run's sync back onto main failed; your work is safe/);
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
    assert.match(r.stderr, /The AFK run's sync back onto main failed/);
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
    assert.match(r.stderr, /The AFK run's sync back onto main failed/);
    assert.doesNotMatch(r.stderr, /Preserved branch:/, "the guide body is log-only (#263)");
    const log = readFileSync(join(h.dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.match(log, /Preserved branch: sandcastle\/20261021-120510-f63f43/);
  } finally {
    h.cleanup();
  }
});


function preflightRun(repoDir) {
  return run(
    [
      'die() { printf "REFUSAL: %s\\n" "$*" >&2; exit 9; }',
      `cd ${JSON.stringify(repoDir)}`,
      "afksync_preflight",
    ].join("\n")
  );
}

const writeMergeHead = (dir, g) => writeFileSync(join(dir, ".git", "MERGE_HEAD"), g(["rev-parse", "HEAD"]).stdout);

const REPO_SETUPS = {
  dirty: (dir) => writeFileSync(join(dir, "tracked.txt"), "one\ntwo\n"),
  "mid-merge": writeMergeHead,
  "auto-merge-live": writeMergeHead,
  "cherry-pick": (dir, g) => writeFileSync(join(dir, ".git", "CHERRY_PICK_HEAD"), g(["rev-parse", "HEAD"]).stdout),
  rebase: (dir) => mkdirSync(join(dir, ".git", "rebase-merge"), { recursive: true }),
  "squash-conflict": (dir, g) => {
    g(["checkout", "-q", "-b", "side"]);
    writeFileSync(join(dir, "tracked.txt"), "side\n");
    g(["add", "tracked.txt"]);
    g(["commit", "-q", "-m", "side"]);
    g(["checkout", "-q", "main"]);
    writeFileSync(join(dir, "tracked.txt"), "main\n");
    g(["add", "tracked.txt"]);
    g(["commit", "-q", "-m", "main"]);
    g(["merge", "--squash", "side"]);
  },
  lock: (dir, g) => writeFileSync(join(dir, g(["rev-parse", "--git-path", "index.lock"]).stdout.trim()), ""),
  detached: (dir, g) => g(["checkout", "-q", "--detach"]),
  untracked: (dir) => writeFileSync(join(dir, "scratch.txt"), "untracked\n"),
};

const AUTO_MERGE_STATES = new Set(["auto-merge", "auto-merge-live", "squash-conflict", "cherry-pick", "rebase"]);

function withRepo(state) {
  const dir = mkdtempSync(join(tmpdir(), "afksync-pf-"));
  const g = (args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  const rev = (ref) => {
    const r = g(["rev-parse", "--verify", "--quiet", ref]);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.email", "pf@test"]);
  g(["config", "user.name", "pf"]);
  writeFileSync(join(dir, "tracked.txt"), "one\n");
  g(["add", "tracked.txt"]);
  g(["commit", "-q", "-m", "seed"]);
  REPO_SETUPS[state]?.(dir, g);
  if (AUTO_MERGE_STATES.has(state)) g(["update-ref", "AUTO_MERGE", "HEAD^{tree}"]);
  return { dir, rev, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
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

test("preflight clears a stale AUTO_MERGE ref (nothing in progress) and passes, naming the cleanup", () => {
  const h = withRepo("auto-merge");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 0, `stderr was: ${r.stderr}`);
    assert.match(r.stderr, /cleared a stale AUTO_MERGE ref/);
    assert.equal(h.rev("AUTO_MERGE"), null, "the stale ref is gone — the next launch is launch-safe again");
  } finally {
    h.cleanup();
  }
});

test("preflight still refuses a live AUTO_MERGE (MERGE_HEAD set) and keeps the ref", () => {
  const h = withRepo("auto-merge-live");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /merge is already in progress/);
    assert.match(r.stderr, /git merge --abort/);
    assert.ok(h.rev("AUTO_MERGE"), "an in-progress operation's AUTO_MERGE is never deleted");
  } finally {
    h.cleanup();
  }
});

test("preflight refuses a stopped cherry-pick or rebase carrying AUTO_MERGE, keeping the ref", () => {
  for (const state of ["cherry-pick", "rebase"]) {
    const h = withRepo(state);
    try {
      const r = preflightRun(h.dir);
      assert.equal(r.status, 9, `${state}: stderr was ${r.stderr}`);
      assert.match(r.stderr, /merge is already in progress/);
      assert.ok(h.rev("AUTO_MERGE"), `${state}: the ref belongs to the stopped operation`);
    } finally {
      h.cleanup();
    }
  }
});

test("preflight refuses an unmerged index carrying AUTO_MERGE (a --squash conflict) and keeps the ref", () => {
  const h = withRepo("squash-conflict");
  try {
    const r = preflightRun(h.dir);
    assert.equal(r.status, 9);
    assert.match(r.stderr, /uncommitted changes/);
    assert.ok(h.rev("AUTO_MERGE"), "conflict resolution may rely on AUTO_MERGE — never delete it before the tree is clean");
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
  const runAt = tpl.indexOf("npx --offline --no tsx .sandcastle/main.mts");
  assert.ok(sourceAt !== -1 && pfAt !== -1 && runAt !== -1);
  assert.ok(pfAt > sourceAt, "the preflight call must follow the source");
  assert.ok(pfAt < runAt, "the preflight must run BEFORE the run — launch-time, not post-mortem");
  assert.equal(tpl.split("source bin/lib/afksync.sh").length - 1, 1, "exactly one source site");
});


function cliPreflight(repoDir) {
  return spawnSync("bash", [LIB, "--preflight"], { cwd: repoDir, encoding: "utf8" });
}

const CLI_CASES = [
  { state: "clean", expect: 0, why: "a clean clone is launch-safe" },
  { state: "untracked", expect: 0, why: "untracked scratch stays exempt in CLI mode too" },
  { state: "auto-merge", expect: 0, note: /cleared a stale AUTO_MERGE ref/, why: "a lone AUTO_MERGE is residue — self-heal, then launch", verify: (h) => assert.equal(h.rev("AUTO_MERGE"), null) },
  { state: "dirty", expect: 1, text: [/uncommitted changes/, /commit or stash/] },
  { state: "mid-merge", expect: 1, text: [/merge is already in progress/, /git merge --abort/] },
  { state: "auto-merge-live", expect: 1, text: [/merge is already in progress/], verify: (h) => assert.ok(h.rev("AUTO_MERGE")) },
  { state: "squash-conflict", expect: 1, text: [/uncommitted changes/], verify: (h) => assert.ok(h.rev("AUTO_MERGE")) },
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
        if (c.note) assert.match(r.stderr, c.note, `stderr was: ${r.stderr}`);
        else assert.equal(r.stderr, "", "launch-safe must be silent — the refusal text is the non-zero channel");
      } else {
        for (const re of c.text) assert.match(r.stderr, re, `stderr was: ${r.stderr}`);
        assert.equal(r.stdout, "", "refusals are stderr-only");
      }
      if (c.verify) c.verify(h);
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
