// Seam: the deterministic run-end report (issue #181) — bin/lib/afkreport.sh,
// sourced by bin/afk.sh and called after both stream chains drain. It derives
// issue attribution from git facts alone (the run base pinned at launch vs
// HEAD at run end, subjects parsed for the `#<number>:` convention), queries
// the tracker state as best-effort enrichment (gh), and appends the same
// banner grammar afklog.awk uses — blank, ━×55 rule, event, rule, blank — to
// the human log. Everything here is exercisable offline: a scratch git repo
// for the facts, a stubbed gh on PATH for the tracker, and the literal
// expected strings come from the #181 issue's acceptance criteria (an
// independent spec, not a copy of the module's logic).
//
// Contract pinned hardest: the report is NEVER a failure path. No gh, a hung
// gh, commits without the `#<n>:` convention, an unreadable run base — every
// degradation has its own explicit line, and every entry point returns 0.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const MODULE = resolve(import.meta.dirname, "..", "bin", "lib", "afkreport.sh");
const RULE = "━".repeat(55);

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "afkreport-"));
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q");
  git("symbolic-ref", "HEAD", "refs/heads/main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  writeFileSync(join(dir, "seed.txt"), "seed\n");
  git("add", "-A");
  git("commit", "-q", "-m", "seed");
  return { dir, git };
}

// Run a snippet with the module sourced, inside the scratch repo. gh is
// absent unless a stub dir is passed (the stub shadows the host's gh).
function run(repo, script, { stub = null, env = {} } = {}) {
  const e = { ...process.env };
  if (stub) e.PATH = `${stub}:${process.env.PATH}`;
  Object.assign(e, env);
  return spawnSync(
    "bash",
    ["-c", `set -euo pipefail\nsource ${JSON.stringify(MODULE)}\n${script}`],
    { cwd: repo, encoding: "utf8", env: e },
  );
}

const NO_GH = mkdtempSync(join(tmpdir(), "afkreport-nogh-"));
writeFileSync(join(NO_GH, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });   // a broken gh: the deterministic offline stand-in for the host binary

function makeStub(dir, body) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "gh"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return dir;
}

const banner = (text) => `\n${RULE}\n${text}\n${RULE}\n\n`;

test("#181 pin_base: the run base and host branch are pinned before the child starts", () => {
  const { dir, git } = makeRepo();
  try {
    const r = run(dir, "afkreport_pin_base\nprintf '%s|%s\\n' \"$AFKREPORT_BASE\" \"$AFKREPORT_HOSTBRANCH\"\n");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${git("rev-parse", "HEAD")}|main\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 close banner: one #<n>: commit → per-issue banner with tracker state, sync outcome, hash + subject", () => {
  const { dir, git } = makeRepo();
  try {
    // The launcher's real sequence: pin the base, THEN the child commits, THEN emit.
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#181: make the log readable"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr); // never a failure path — a broken gh is the degradation, not a crash
    const sha7 = git("rev-parse", "--short", "HEAD");
    // #260 re-key: "closed on merge" is the launcher's own closure claim
    // (state: closed); with the tracker unavailable the banner states the
    // synced-work fact and defers closure to the push-straggler check.
    const expected = banner(`✔ ISSUE #181 synced to main — 1 commit · tracker state: tracker unavailable (closure rides the push-straggler check) · ${sha7} "#181: make the log readable"`) +
      banner("■ RUN END — 1 issue touched: #181 · 1 commit synced to main");
    assert.equal(readFileSync(join(dir, "out.log"), "utf8"), expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 multiple commits, multiple issues: one banner per issue in first-appearance order", () => {
  const { dir, git } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#181: first"',
      'git commit -q --allow-empty -m "#182: second"',
      'git commit -q --allow-empty -m "#181: follow-up"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const s1 = git("rev-parse", "--short", "HEAD~2");
    const s2 = git("rev-parse", "--short", "HEAD~1");
    const s3 = git("rev-parse", "--short", "HEAD");
    const out = readFileSync(join(dir, "out.log"), "utf8");
    assert.equal(out,
      banner(`✔ ISSUE #181 synced to main — 2 commits · tracker state: tracker unavailable (closure rides the push-straggler check) · ${s1} "#181: first", ${s3} "#181: follow-up"`) +
      banner(`✔ ISSUE #182 synced to main — 1 commit · tracker state: tracker unavailable (closure rides the push-straggler check) · ${s2} "#182: second"`) +
      banner("■ RUN END — 2 issues touched: #181, #182 · 3 commits synced to main"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#182 collision: an issue number that prefixes an earlier one is never dropped (#23 synced before #2)", () => {
  const { dir, git } = makeRepo();
  try {
    // The collision class (#182): a seen-set probed by leading delimiter only
    // records `\n23`, whose prefix `\n2` then matches #2 — dropped banner,
    // missing summary entry, wrong count. Order is the trigger: #2 first is
    // fine, #23 first must not swallow #2.
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#23: the longer number lands first"',
      'git commit -q --allow-empty -m "#2: the shorter number must not be swallowed"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const s1 = git("rev-parse", "--short", "HEAD~1");
    const s2 = git("rev-parse", "--short", "HEAD");
    const out = readFileSync(join(dir, "out.log"), "utf8");
    assert.equal(out,
      banner(`✔ ISSUE #23 synced to main — 1 commit · tracker state: tracker unavailable (closure rides the push-straggler check) · ${s1} "#23: the longer number lands first"`) +
      banner(`✔ ISSUE #2 synced to main — 1 commit · tracker state: tracker unavailable (closure rides the push-straggler check) · ${s2} "#2: the shorter number must not be swallowed"`) +
      banner("■ RUN END — 2 issues touched: #23, #2 · 2 commits synced to main"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 tracker state: gh answers → closed / still open, and still-open flags → blocked in the summary", () => {
  const { dir, git } = makeRepo();
  try {
    const stub = makeStub(join(dir, "stub"), 'case "$3" in 181) printf "CLOSED\\n";; *) printf "OPEN\\n";; esac');
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#181: synced and closed"',
      'git commit -q --allow-empty -m "#182: synced but open"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub });
    assert.equal(r.status, 0, r.stderr);
    const out = readFileSync(join(dir, "out.log"), "utf8");
    assert.match(out, /✔ ISSUE #181 closed on merge — 1 commit synced to main · tracker state: closed · /);
    assert.match(out, /⚠ ISSUE #182 NOT CLOSED — 1 commit synced to main but the tracker still shows it open; the push-straggler check closes it after the next landing · /);
    assert.match(out, /■ RUN END — 2 issues touched: #181, #182 \(still open → blocked\) · 2 commits synced to main/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 tracker state: a hung gh degrades to 'tracker unavailable' — bounded, never wedges the run end", () => {
  const { dir, git } = makeRepo();
  try {
    const stub = makeStub(join(dir, "stub"), "sleep 30; printf 'CLOSED\\n'");
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#181: slow tracker"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub, env: { AFKREPORT_GH_TIMEOUT: "1" } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(dir, "out.log"), "utf8"), /✔ ISSUE #181 synced to main — .* tracker state: tracker unavailable \(closure rides the push-straggler check\) · /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 tracker state: a garbage gh answer degrades to 'tracker unavailable' (never fabricated)", () => {
  const { dir, git } = makeRepo();
  try {
    const stub = makeStub(join(dir, "stub"), "printf 'MERVYN\\n'");
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#181: weird tracker"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(dir, "out.log"), "utf8"), /tracker state: tracker unavailable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 graceful degradation: commits without the #<n>: convention → explicit attribution-unavailable line", () => {
  const { dir, git } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "fix the launcher"',
      'git commit -q --allow-empty -m "#181: one attributed, one not"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const sha7 = git("rev-parse", "--short", "HEAD");
    const out = readFileSync(join(dir, "out.log"), "utf8");
    assert.equal(out,
      banner(`✔ ISSUE #181 synced to main — 1 commit · tracker state: tracker unavailable (closure rides the push-straggler check) · ${sha7} "#181: one attributed, one not"`) +
      banner("■ RUN END — 1 issue touched: #181 · 2 commits synced to main"),
      "unattributed commits are still counted in the sync outcome, just never attributed",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#261: a refused sync with staged commits never says 'nothing to sync' — the staged work is attributed from its subjects", () => {
  const { dir, git } = makeRepo();
  try {
    // The #261 incident shape: the boundary refused (main moved), this run's
    // commits sit on afk/staging, and the report must say "sync refused" —
    // never the false "nothing to sync" that contradicted the repair block.
    const r = run(dir, [
      "afkreport_pin_base",
      "git checkout -q -b afk/staging",
      'git commit -q --allow-empty -m "#261: staged, never landed"',
      "git checkout -q main",
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const sha7 = git("rev-parse", "--short", "afk/staging");
    const out = readFileSync(join(dir, "out.log"), "utf8");
    assert.match(out, /◆ ISSUE #261 staged — 1 commit on afk\/staging, not yet merged into main · tracker state: tracker unavailable · /);
    assert.match(out, new RegExp(`${sha7.replace(/\+/g, "\\$&")} "#261: staged, never landed"`));
    assert.match(out, /■ RUN END — sync refused: 1 issue staged on afk\/staging \(1 commit, recovery guide above\) — nothing reached main yet/);
    assert.ok(!out.includes("nothing to sync"), "the false wording is retired");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#261: staged commits without the #<n>: convention still report the refusal, with the commit count", () => {
  const { dir } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      "git checkout -q -b afk/staging",
      'git commit -q --allow-empty -m "unattributed staged work"',
      "git checkout -q main",
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const out = readFileSync(join(dir, "out.log"), "utf8");
    assert.match(out, /■ RUN END — sync refused: 1 commit staged on afk\/staging \(no "#<n>:" subjects; recovery guide above\) — nothing reached main yet/);
    assert.ok(!out.includes("nothing to sync"), "the false wording is retired");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#261: a true zero (no synced commits, staging empty or absent) keeps the 'nothing to sync' wording", () => {
  const { dir } = makeRepo();
  try {
    const r = run(dir, 'afkreport_pin_base\nafkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log\n');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      readFileSync(join(dir, "out.log"), "utf8"),
      banner("■ RUN END — issue attribution unavailable · sync outcome: nothing to sync (no agent commits reached main)"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 graceful degradation: an empty run base → 'sync outcome unknown', never a crash", () => {
  const { dir } = makeRepo();
  try {
    const r = run(dir, 'afkreport_emit "" "main" out.log\n');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      readFileSync(join(dir, "out.log"), "utf8"),
      banner("■ RUN END — issue attribution unavailable · sync outcome unknown (run base unavailable)"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 sync-failed line: the human log states the failure with the preserved branch", () => {
  const { dir } = makeRepo();
  try {
    const r = run(dir, 'afkreport_sync_failed "sandcastle/20261022-085941-3faad7" "main" out.log\n');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      readFileSync(join(dir, "out.log"), "utf8"),
      banner("■ RUN END — sync failed: nothing reached main · issue attribution unavailable · agent branch preserved: sandcastle/20261022-085941-3faad7 (recovery guide on the terminal)"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 style: the appended report is plain text — no ANSI escapes, rule is exactly 55 ━", () => {
  const { dir, git } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#181: style check"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const out = readFileSync(join(dir, "out.log"), "utf8");
    assert.doesNotMatch(out, /\x1b/, "no escape sequences — tail, less, and editors read this file");
    for (const line of out.split("\n")) {
      if (line.includes("━")) assert.match(line, /^━{55}$/, "every rule line is exactly 55 ━");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── #262: the sync-refusal record and the next-launch reconciliation note ──
// The refused run-end banner (#261) is written once and stays true; what it
// never records is the RESOLUTION — after the human merges staging by hand,
// a log reader must infer it. The launcher writes a machine-local record at
// refusal-report time and resolves it at the next launch: reachable → note
// (mechanism-neutral: a manual merge and the queue loop's absorb boundary
// are topologically identical, and #261's doctrine is never a false claim);
// still stranded → silence, record kept; branch deleted without landing →
// the deleted note, record cleared (the human chose it); squash/cherry-pick
// reconciles count as landed (patch-equivalence, bounded by a successful
// non-empty cherry); a corrupt record degrades to silence + clear; a
// missing record is plain silence. Everything is best-effort, never fatal.

function writeMarker(dir, body) {
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle", "last-sync-refused"), body);
}
function readMarker(dir) {
  try { return readFileSync(join(dir, ".sandcastle", "last-sync-refused"), "utf8"); }
  catch { return null; }
}

test("#262: the refused-boundary report writes the record (tip + host + count), best-effort", () => {
  const { dir, git } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      "git checkout -q -b afk/staging",
      'git commit -q --allow-empty -m "#262: staged, refused"',
      "git checkout -q main",
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const tip = git("rev-parse", "afk/staging");
    const m = readMarker(dir);
    assert.match(m ?? "", new RegExp(`^branch afk/staging\\nhost main\\ntip ${tip}\\ncount 1\\nat \\d{4}-`, "m"),
      "the record names the staging branch, host branch, full tip sha, commit count and timestamp");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#262: reconcile — staged tip reachable from the host branch → note in log + stdout, record cleared", () => {
  const { dir, git } = makeRepo();
  try {
    git("checkout", "-q", "-b", "afk/staging");
    git("commit", "-q", "--allow-empty", "-m", "#262: staged work");
    const tip = git("rev-parse", "afk/staging");
    git("checkout", "-q", "main");
    git("merge", "-q", "--ff-only", "afk/staging");   // the human's manual reconcile
    writeMarker(dir, `branch afk/staging\nhost main\ntip ${tip}\ncount 1\nat 2026-01-01T00:00:00Z\n`);
    const r = run(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const sha7 = git("rev-parse", "--short", tip);
    assert.equal(r.stdout, `prior run's staged commits (tip ${sha7}, 1 commit(s)) are reachable from main — refusal record reconciled.\n`,
      "the note text is printed on stdout for the launcher's info voice");
    assert.match(readFileSync(join(dir, "out.log"), "utf8"),
      new RegExp(`prior run's staged commits \\(tip ${sha7}, 1 commit\\(s\\)\\) are reachable from main — refusal record reconciled\\.`),
      "the same text lands in the human log as a banner");
    assert.equal(readMarker(dir), null, "the record is cleared once resolved");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#262: reconcile — still stranded (branch lives, tip unreachable) → silence, record kept", () => {
  const { dir, git } = makeRepo();
  try {
    git("checkout", "-q", "-b", "afk/staging");
    git("commit", "-q", "--allow-empty", "-m", "#262: still stranded");
    const tip = git("rev-parse", "afk/staging");
    git("checkout", "-q", "main");
    writeMarker(dir, `branch afk/staging\nhost main\ntip ${tip}\ncount 1\nat 2026-01-01T00:00:00Z\n`);
    const r = run(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "stranded work is silent — the next refused banner reports it");
    let logtext = null;
    try { logtext = readFileSync(join(dir, "out.log"), "utf8"); } catch { /* silent case: the log is never created */ }
    assert.ok(!logtext || !logtext.includes("prior run's"), "nothing appended to the log");
    assert.match(readMarker(dir) ?? "", new RegExp(`^tip ${tip}$`, "m"), "the record survives for the next launch");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#262: reconcile — branch deleted without landing → the deleted note, record cleared", () => {
  const { dir, git } = makeRepo();
  try {
    git("checkout", "-q", "-b", "afk/staging");
    git("commit", "-q", "--allow-empty", "-m", "#262: doomed staged work");
    const tip = git("rev-parse", "afk/staging");
    git("checkout", "-q", "main");
    git("branch", "-q", "-D", "afk/staging");   // deleted, never merged — tip object still exists (reflog keeps it)
    writeMarker(dir, `branch afk/staging\nhost main\ntip ${tip}\ncount 1\nat 2026-01-01T00:00:00Z\n`);
    const r = run(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "prior run's staged work is gone — branch deleted, not merged.\n");
    assert.match(readFileSync(join(dir, "out.log"), "utf8"), /prior run's staged work is gone — branch deleted, not merged\./);
    assert.equal(readMarker(dir), null, "the human chose it — the record clears");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#262: reconcile — squash-merge then delete still reconciles (patch-equivalence, not topology)", () => {
  const { dir, git } = makeRepo();
  try {
    writeFileSync(join(dir, "work.txt"), "staged\n");
    git("checkout", "-q", "-b", "afk/staging");
    git("add", "-A");
    git("commit", "-q", "-m", "#262: staged work");
    const tip = git("rev-parse", "afk/staging");
    git("checkout", "-q", "main");
    git("merge", "-q", "--squash", "afk/staging");
    git("commit", "-q", "-m", "#262: squash-landed by hand");
    git("branch", "-q", "-D", "afk/staging");   // the tip is now unreachable in topology but its patch is in main
    writeMarker(dir, `branch afk/staging\nhost main\ntip ${tip}\ncount 1\nat 2026-01-01T00:00:00Z\n`);
    const r = run(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const sha7 = git("rev-parse", "--short", tip);
    assert.match(r.stdout, new RegExp(`prior run's staged commits \\(tip ${sha7}, 1 commit\\(s\\)\\) are reachable from main — refusal record reconciled\\.`),
      "a squash/cherry-pick reconcile is a landed reconcile — the note fires");
    assert.equal(readMarker(dir), null, "resolved — record cleared");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#262: reconcile — corrupt or missing record degrades to silence (never a failed launch)", () => {
  const { dir } = makeRepo();
  try {
    writeMarker(dir, "not a marker at all\nrandom junk: ¶¶\n");
    let r = run(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr, "a corrupt record must not fail the launcher");
    assert.equal(r.stdout, "", "corrupt record → silence");
    assert.equal(readMarker(dir), null, "corrupt record → cleared (a broken record must not linger)");
    // Missing record: plain silence, still exit 0.
    r = run(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "missing record → silence");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#262: reconcile — recorded host branch renamed falls back to the current one (never strands the note)", () => {
  const { dir, git } = makeRepo();
  try {
    git("checkout", "-q", "-b", "afk/staging");
    git("commit", "-q", "--allow-empty", "-m", "#262: staged work");
    const tip = git("rev-parse", "afk/staging");
    git("checkout", "-q", "main");
    git("merge", "-q", "--ff-only", "afk/staging");
    git("branch", "-q", "-m", "trunk");   // the recorded ref is gone; the current host branch holds the work
    writeMarker(dir, `branch afk/staging\nhost main\ntip ${tip}\ncount 1\nat 2026-01-01T00:00:00Z\n`);
    const r = run(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /are reachable from trunk — refusal record reconciled\./,
      "the fallback ref resolves the note; a rename must not strand it");
    assert.equal(readMarker(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
