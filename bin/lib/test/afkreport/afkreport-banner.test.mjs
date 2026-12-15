import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeAfkreportRepo, runAfkreportScript, NO_GH, makeStub, banner } from "./afkreport-helpers.mjs";

test("#181 pin_base: the run base and host branch are pinned before the child starts", () => {
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, "afkreport_pin_base\nprintf '%s|%s\\n' \"$AFKREPORT_BASE\" \"$AFKREPORT_HOSTBRANCH\"\n");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${git(["rev-parse", "HEAD"])}|main\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 close banner: one #<n>: commit → per-issue banner with tracker state, sync outcome, hash + subject", () => {
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#181: make the log readable"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const sha7 = git(["rev-parse", "--short", "HEAD"]);
    const expected = banner(`✔ ISSUE #181 synced — 1 commit`, `to main · tracker state: tracker unavailable (closure rides the push-straggler check) · ${sha7} "#181: make the log readable"`) +
      banner("■ RUN END — 1 issue touched · 1 commit synced", "#181 · synced to main");
    assert.equal(readFileSync(join(dir, "out.log"), "utf8"), expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 multiple commits, multiple issues: one banner per issue in first-appearance order", () => {
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#181: first"',
      'git commit -q --allow-empty -m "#182: second"',
      'git commit -q --allow-empty -m "#181: follow-up"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const s1 = git(["rev-parse", "--short", "HEAD~2"]);
    const s2 = git(["rev-parse", "--short", "HEAD~1"]);
    const s3 = git(["rev-parse", "--short", "HEAD"]);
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
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "#23: the longer number lands first"',
      'git commit -q --allow-empty -m "#2: the shorter number must not be swallowed"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const s1 = git(["rev-parse", "--short", "HEAD~1"]);
    const s2 = git(["rev-parse", "--short", "HEAD"]);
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
  const { dir, git } = makeAfkreportRepo();
  try {
    const stub = makeStub(join(dir, "stub"), 'case "$3" in 181) printf "CLOSED\\n";; *) printf "OPEN\\n";; esac');
    const r = runAfkreportScript(dir, [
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
  const { dir, git } = makeAfkreportRepo();
  try {
    const stub = makeStub(join(dir, "stub"), "sleep 30 </dev/null >/dev/null 2>&1; printf 'CLOSED\\n'");
    const r = runAfkreportScript(dir, [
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
  const { dir, git } = makeAfkreportRepo();
  try {
    const stub = makeStub(join(dir, "stub"), "printf 'MERVYN\\n'");
    const r = runAfkreportScript(dir, [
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
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      'git commit -q --allow-empty -m "fix the launcher"',
      'git commit -q --allow-empty -m "#181: one attributed, one not"',
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const sha7 = git(["rev-parse", "--short", "HEAD"]);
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

test("#181 graceful degradation: an empty run base → 'sync outcome unknown', never a crash", () => {
  const { dir } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, 'afkreport_emit "" "main" out.log\n');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      readFileSync(join(dir, "out.log"), "utf8"),
      banner("■ RUN END — attribution unavailable · sync outcome unknown", "the run base was unavailable"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 style: the appended report is plain text — no ANSI escapes, rule is exactly 55 ━", () => {
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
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
