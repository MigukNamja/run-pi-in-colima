import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MODULE, makeAfkreportRepo, runAfkreportScript, NO_GH } from "./afkreport-helpers.mjs";

function writeMarker(dir, body) {
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle", "last-sync-refused"), body);
}
function readMarker(dir) {
  try { return readFileSync(join(dir, ".sandcastle", "last-sync-refused"), "utf8"); }
  catch { return null; }
}

test("#262: the refused-boundary report writes the record (tip + host + count), best-effort", () => {
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      "git checkout -q -b afk/staging",
      'git commit -q --allow-empty -m "#262: staged, refused"',
      "git checkout -q main",
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const tip = git(["rev-parse", "afk/staging"]);
    const m = readMarker(dir);
    assert.match(m ?? "", new RegExp(`^branch afk/staging\\nhost main\\ntip ${tip}\\ncount 1\\nat \\d{4}-`, "m"),
      "the record names the staging branch, host branch, full tip sha, commit count and timestamp");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#262: reconcile — staged tip reachable from the host branch → note in log + stdout, record cleared", () => {
  const { dir, git } = makeAfkreportRepo();
  try {
    git(["checkout", "-q", "-b", "afk/staging"]);
    git(["commit", "-q", "--allow-empty", "-m", "#262: staged work"]);
    const tip = git(["rev-parse", "afk/staging"]);
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--ff-only", "afk/staging"]);
    writeMarker(dir, `branch afk/staging\nhost main\ntip ${tip}\ncount 1\nat 2026-01-01T00:00:00Z\n`);
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const sha7 = git(["rev-parse", "--short", tip]);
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
  const { dir, git } = makeAfkreportRepo();
  try {
    git(["checkout", "-q", "-b", "afk/staging"]);
    git(["commit", "-q", "--allow-empty", "-m", "#262: still stranded"]);
    const tip = git(["rev-parse", "afk/staging"]);
    git(["checkout", "-q", "main"]);
    writeMarker(dir, `branch afk/staging\nhost main\ntip ${tip}\ncount 1\nat 2026-01-01T00:00:00Z\n`);
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "stranded work is silent — the next refused banner reports it");
    const logPath = join(dir, "out.log");
    const logtext = existsSync(logPath) ? readFileSync(logPath, "utf8") : null;
    assert.ok(!logtext || !logtext.includes("prior run's"), "nothing appended to the log");
    assert.match(readMarker(dir) ?? "", new RegExp(`^tip ${tip}$`, "m"), "the record survives for the next launch");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#262: reconcile — branch deleted without landing → the deleted note, record cleared", () => {
  const { dir, git } = makeAfkreportRepo();
  try {
    git(["checkout", "-q", "-b", "afk/staging"]);
    git(["commit", "-q", "--allow-empty", "-m", "#262: doomed staged work"]);
    const tip = git(["rev-parse", "afk/staging"]);
    git(["checkout", "-q", "main"]);
    git(["branch", "-q", "-D", "afk/staging"]);
    writeMarker(dir, `branch afk/staging\nhost main\ntip ${tip}\ncount 1\nat 2026-01-01T00:00:00Z\n`);
    const r = runAfkreportScript(dir, [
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
  const { dir, git } = makeAfkreportRepo();
  try {
    writeFileSync(join(dir, "work.txt"), "staged\n");
    git(["checkout", "-q", "-b", "afk/staging"]);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "#262: staged work"]);
    const tip = git(["rev-parse", "afk/staging"]);
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--squash", "afk/staging"]);
    git(["commit", "-q", "-m", "#262: squash-landed by hand"]);
    git(["branch", "-q", "-D", "afk/staging"]);
    writeMarker(dir, `branch afk/staging\nhost main\ntip ${tip}\ncount 1\nat 2026-01-01T00:00:00Z\n`);
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const sha7 = git(["rev-parse", "--short", tip]);
    assert.match(r.stdout, new RegExp(`prior run's staged commits \\(tip ${sha7}, 1 commit\\(s\\)\\) are reachable from main — refusal record reconciled\\.`),
      "a squash/cherry-pick reconcile is a landed reconcile — the note fires");
    assert.equal(readMarker(dir), null, "resolved — record cleared");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#262: reconcile — corrupt or missing record degrades to silence (never a failed launch)", () => {
  const { dir } = makeAfkreportRepo();
  try {
    writeMarker(dir, "not a marker at all\nrandom junk: ¶¶\n");
    let r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      '_note="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" out.log)" || true',
      'if [[ -n "$_note" ]]; then printf "%s\\n" "$_note"; fi',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr, "a corrupt record must not fail the launcher");
    assert.equal(r.stdout, "", "corrupt record → silence");
    assert.equal(readMarker(dir), null, "corrupt record → cleared (a broken record must not linger)");
    r = runAfkreportScript(dir, [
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
  const { dir, git } = makeAfkreportRepo();
  try {
    git(["checkout", "-q", "-b", "afk/staging"]);
    git(["commit", "-q", "--allow-empty", "-m", "#262: staged work"]);
    const tip = git(["rev-parse", "afk/staging"]);
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--ff-only", "afk/staging"]);
    git(["branch", "-q", "-m", "trunk"]);
    writeMarker(dir, `branch afk/staging\nhost main\ntip ${tip}\ncount 1\nat 2026-01-01T00:00:00Z\n`);
    const r = runAfkreportScript(dir, [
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

test("#666 the entry sources the topic modules from its own dir; every afkreport function is defined exactly once across the set", () => {
  const entry = readFileSync(MODULE, "utf8");
  const files = ["afkreport.sh", "afkreportlib/banner.sh", "afkreportlib/tracker.sh", "afkreportlib/attribution.sh", "afkreportlib/reconcile.sh", "afkreportlib/staged.sh"];
  const defs = new Map();
  for (const f of files) {
    const src = readFileSync(resolve(MODULE, "..", f), "utf8");
    if (f !== "afkreport.sh") assert.equal([...entry.matchAll(new RegExp(`^source "\\$AFKREPORT_DIR/${f}" \\|\\| return 1$`, "gm"))].length, 1, `${f} sourced exactly once from its own dir`);
    for (const m of src.matchAll(/^(afkreport_\w+)\(\)/gm)) defs.set(m[1], [...(defs.get(m[1]) ?? []), f]);
  }
  assert.deepEqual([...defs.entries()].filter(([, s]) => s.length > 1), [], "one definition site per afkreport function");
  assert.deepEqual([...entry.matchAll(/^(afkreport_\w+)\(\)/gm)].map((m) => m[1]), ["afkreport_pin_base", "afkreport_emit"], "pin_base and emit stay in the entry with the run-base pin and the orchestrator the modules feed");
});
