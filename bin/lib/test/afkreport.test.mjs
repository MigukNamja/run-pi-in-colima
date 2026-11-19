import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const MODULE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afkreport.sh");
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
writeFileSync(join(NO_GH, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

function makeStub(dir, body) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "gh"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return dir;
}

const banner = (text, detail = "") => `\n${RULE}\n${text}\n${detail ? `    ${detail}\n` : ""}${RULE}\n\n`;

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
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#181: make the log readable"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const sha7 = git("rev-parse", "--short", "HEAD");
    const expected = banner(`✔ ISSUE #181 synced — 1 commit`, `to main · tracker state: tracker unavailable (closure rides the push-straggler check) · ${sha7} "#181: make the log readable"`) +
      banner("■ RUN END — 1 issue touched · 1 commit synced", "#181 · synced to main");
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
      banner(`✔ ISSUE #181 synced — 2 commits`, `to main · tracker state: tracker unavailable (closure rides the push-straggler check) · ${s1} "#181: first", ${s3} "#181: follow-up"`) +
      banner(`✔ ISSUE #182 synced — 1 commit`, `to main · tracker state: tracker unavailable (closure rides the push-straggler check) · ${s2} "#182: second"`) +
      banner("■ RUN END — 2 issues touched · 3 commits synced", "#181, #182 · synced to main"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#182 collision: an issue number that prefixes an earlier one is never dropped (#23 synced before #2)", () => {
  const { dir, git } = makeRepo();
  try {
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
      banner(`✔ ISSUE #23 synced — 1 commit`, `to main · tracker state: tracker unavailable (closure rides the push-straggler check) · ${s1} "#23: the longer number lands first"`) +
      banner(`✔ ISSUE #2 synced — 1 commit`, `to main · tracker state: tracker unavailable (closure rides the push-straggler check) · ${s2} "#2: the shorter number must not be swallowed"`) +
      banner("■ RUN END — 2 issues touched · 2 commits synced", "#23, #2 · synced to main"),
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
    assert.match(out, /✔ ISSUE #181 closed on merge\n    1 commit synced to main · tracker state: closed · /);
    assert.match(out, /⚠ ISSUE #182 NOT CLOSED — the tracker still shows it open\n    1 commit synced to main; the push-straggler check closes it after the next landing · /);
    assert.match(out, /■ RUN END — 2 issues touched · 2 commits synced\n    #181, #182 \(still open → blocked\) · synced to main/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 tracker state: a hung gh degrades to 'tracker unavailable' — bounded, never wedges the run end", () => {
  const { dir, git } = makeRepo();
  try {
    const stub = makeStub(join(dir, "stub"), "sleep 30 </dev/null >/dev/null 2>&1; printf 'CLOSED\\n'");
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#181: slow tracker"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub, env: { AFKREPORT_GH_TIMEOUT: "1" } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(dir, "out.log"), "utf8"), /✔ ISSUE #181 synced — 1 commit\n    to main · tracker state: tracker unavailable \(closure rides the push-straggler check\) · /);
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
      banner(`✔ ISSUE #181 synced — 1 commit`, `to main · tracker state: tracker unavailable (closure rides the push-straggler check) · ${sha7} "#181: one attributed, one not"`) +
      banner("■ RUN END — 1 issue touched · 2 commits synced", "#181 · synced to main"),
      "unattributed commits are still counted in the sync outcome, just never attributed",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#261: a refused sync with staged commits never says 'nothing to sync' — the staged work is attributed from its subjects", () => {
  const { dir, git } = makeRepo();
  try {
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
    assert.match(out, /◆ ISSUE #261 staged — 1 commit, not yet merged\n    on afk\/staging, not yet merged into main · tracker state: tracker unavailable · /);
    assert.match(out, new RegExp(`${sha7.replace(/\+/g, "\\$&")} "#261: staged, never landed"`));
    assert.match(out, /■ RUN END — sync refused: 1 issue staged \(1 commit\)\n    on afk\/staging; nothing reached main yet; recovery guide above/);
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
    assert.match(out, /■ RUN END — sync refused: 1 commit staged\n    on afk\/staging, no "#<n>:" subjects; nothing reached main yet; recovery guide above/);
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
      banner("■ RUN END — nothing to sync", "no agent commits reached main; issue attribution unavailable"),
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
      banner("■ RUN END — attribution unavailable · sync outcome unknown", "the run base was unavailable"),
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
      banner("■ RUN END — sync failed: nothing reached the host branch", "nothing reached main; branch preserved: sandcastle/20261022-085941-3faad7; attribution unavailable; recovery guide on the terminal"),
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


test("#430 plural: 1 → the singular, 0 and 2+ → the plural", () => {
  const { dir } = makeRepo();
  try {
    const r = run(dir, [
      'printf "%s|%s|%s\\n" "$(afkreport_plural 1 commit commits)" "$(afkreport_plural 2 commit commits)" "$(afkreport_plural 0 issue issues)"',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "commit|commits|issues\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 numbers: ordered distinct numbers in one pass over the records — the #23-before-#2 collision order survives", () => {
  const { dir } = makeRepo();
  try {
    const r = run(dir, [
      'recs="$(printf \'23\\ta\\tx\\n2\\tb\\ty\\n23\\tc\\tz\\n\')"',
      'afkreport_numbers "$recs"',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "23\n2\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 scan_attribution: one records list, the commit count, and the ordered numbers — '#12' (no colon) and '#12x:' (numeric guard) are refused", () => {
  const { dir, git } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#23: the longer number lands first"',
      'git commit -q --allow-empty -m "no marker at all"',
      'git commit -q --allow-empty -m "#12x: the guard refuses a non-numeric suffix"',
      'git commit -q --allow-empty -m "#12"',
      'git commit -q --allow-empty -m "#2: the shorter number after the collision"',
      'afkreport_scan_attribution "$AFKREPORT_BASE..HEAD"',
      'printf "count=%s\\n" "$AFKREPORT_COUNT"',
      'printf "nums=%s\\n" "$AFKREPORT_NUMS"',
      'printf "%s" "$AFKREPORT_RECS"',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const s1 = git("rev-parse", "--short", "HEAD~4");
    const s2 = git("rev-parse", "--short", "HEAD");
    assert.equal(r.stdout, `count=5\nnums=23\n2\n23\t${s1}\t#23: the longer number lands first\n2\t${s2}\t#2: the shorter number after the collision\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 clist: one pass per number yields k and the joined list, commits in rev-list order", () => {
  const { dir, git } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#430: first"',
      'git commit -q --allow-empty -m "unattributed interlude"',
      'git commit -q --allow-empty -m "#430: second"',
      'git commit -q --allow-empty -m "#430: third"',
      'afkreport_scan_attribution "$AFKREPORT_BASE..HEAD"',
      'line="$(afkreport_clist 430)"',
      'printf "k=%s\\n" "${line%%	*}"',
      'printf "clist=%s\\n" "${line#*	}"',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const s1 = git("rev-parse", "--short", "HEAD~3");
    const s2 = git("rev-parse", "--short", "HEAD~1");
    const s3 = git("rev-parse", "--short", "HEAD");
    assert.equal(r.stdout, `k=3\nclist=${s1} "#430: first", ${s2} "#430: second", ${s3} "#430: third"\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 banner: a '#12' subject with no trailing colon is attribution refused — the banner says so", () => {
  const { dir } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#12"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      readFileSync(join(dir, "out.log"), "utf8"),
      banner('■ RUN END — attribution unavailable · 1 commit synced', 'no "#<n>:" commit subjects in the synced work · synced to main'),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 banner: a '#12x: …' subject trips the numeric guard — same unattributed banner, plural commits", () => {
  const { dir } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#12x: digits then a letter"',
      'git commit -q --allow-empty -m "#12y: another guarded one"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      readFileSync(join(dir, "out.log"), "utf8"),
      banner('■ RUN END — attribution unavailable · 2 commits synced', 'no "#<n>:" commit subjects in the synced work · synced to main'),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 banner: one issue across three commits — clist joins in rev-list order, singular issue in the summary", () => {
  const { dir, git } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#430: first"',
      'git commit -q --allow-empty -m "#430: second"',
      'git commit -q --allow-empty -m "#430: third"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const s1 = git("rev-parse", "--short", "HEAD~2");
    const s2 = git("rev-parse", "--short", "HEAD~1");
    const s3 = git("rev-parse", "--short", "HEAD");
    assert.equal(readFileSync(join(dir, "out.log"), "utf8"),
      banner(`✔ ISSUE #430 synced — 3 commits`, `to main · tracker state: tracker unavailable (closure rides the push-straggler check) · ${s1} "#430: first", ${s2} "#430: second", ${s3} "#430: third"`) +
      banner("■ RUN END — 1 issue touched · 3 commits synced", "#430 · synced to main"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 regression: afkreport_emit leaves no cword global behind — both summary branches are localized", () => {
  const { dir, git } = makeRepo();
  try {
    const r = run(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#430: attributed run"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
      'if declare -p cword >/dev/null 2>&1; then echo "LEAK: attributed branch"; exit 9; fi',
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "unattributed run"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
      'if declare -p cword >/dev/null 2>&1; then echo "LEAK: unattributed branch"; exit 9; fi',
      'echo clean',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "clean\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
    git("merge", "-q", "--ff-only", "afk/staging");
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
    try { logtext = readFileSync(join(dir, "out.log"), "utf8"); } catch {  }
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
    git("branch", "-q", "-D", "afk/staging");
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
    git("branch", "-q", "-D", "afk/staging");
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
    git("branch", "-q", "-m", "trunk");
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
