import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeAfkreportRepo, runAfkreportScript, NO_GH, banner } from "./afkreport-helpers.mjs";

test("#430 plural: 1 → the singular, 0 and 2+ → the plural", () => {
  const { dir } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
      'printf "%s|%s|%s\\n" "$(afkreport_plural 1 commit commits)" "$(afkreport_plural 2 commit commits)" "$(afkreport_plural 0 issue issues)"',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "commit|commits|issues\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 numbers: ordered distinct numbers in one pass over the records — the #23-before-#2 collision order survives", () => {
  const { dir } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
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
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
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
    const s1 = git(["rev-parse", "--short", "HEAD~4"]);
    const s2 = git(["rev-parse", "--short", "HEAD"]);
    assert.equal(r.stdout, `count=5\nnums=23\n2\n23\t${s1}\t#23: the longer number lands first\n2\t${s2}\t#2: the shorter number after the collision\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 clist: one pass per number yields k and the joined list, commits in rev-list order", () => {
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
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
    const s1 = git(["rev-parse", "--short", "HEAD~3"]);
    const s2 = git(["rev-parse", "--short", "HEAD~1"]);
    const s3 = git(["rev-parse", "--short", "HEAD"]);
    assert.equal(r.stdout, `k=3\nclist=${s1} "#430: first", ${s2} "#430: second", ${s3} "#430: third"\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 banner: a '#12' subject with no trailing colon is attribution refused — the banner says so", () => {
  const { dir } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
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
  const { dir } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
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
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#430: first"',
      'git commit -q --allow-empty -m "#430: second"',
      'git commit -q --allow-empty -m "#430: third"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const s1 = git(["rev-parse", "--short", "HEAD~2"]);
    const s2 = git(["rev-parse", "--short", "HEAD~1"]);
    const s3 = git(["rev-parse", "--short", "HEAD"]);
    assert.equal(readFileSync(join(dir, "out.log"), "utf8"),
      banner(`✔ ISSUE #430 synced — 3 commits`, `to main · tracker state: tracker unavailable (closure rides the push-straggler check) · ${s1} "#430: first", ${s2} "#430: second", ${s3} "#430: third"`) +
      banner("■ RUN END — 1 issue touched · 3 commits synced", "#430 · synced to main"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#430 regression: afkreport_emit leaves no cword global behind — both summary branches are localized", () => {
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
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
