import assert from "node:assert/strict";

import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AWK, banner, decorate } from "./afklog-helpers.mjs";

test("#193 pick with a map hit: tracker title, ` : ` separator, the model's remainder never rendered", () => {
  const out = decorate("AFK▶ #189 Shared preflight inside main.mts — and while I'm here I will also explore the launcher sources before writing any code\n", {
    map: { 189: "Shared preflight inside main.mts (afksync.sh CLI mode) + single-flight mkdir lock" },
  });
  assert.equal(out, banner("▶ ISSUE #189 : Shared preflight inside main.mts (afksync.sh CLI mode) + single-flight mkdir lock"),
    "the fused prose after the marker is never echoed — five sentences of pollution is the incident this kills");
});

test("#193 run-on close marker (no trailing newline): strict ✓ form with the tracker title", () => {
  const out = decorate("AFK✔ #189 closedNow moving on to the next queue entry\n", { map: { 189: "Shared preflight inside main.mts" } });
  assert.equal(out, banner("✓ ISSUE #189 : Shared preflight inside main.mts"),
    "the run-on tail (closedNow…) is dropped — the icon carries the state");
});

test("#193 well-formed markers with a map hit: the golden delta is the separator (and the close gains a title)", () => {
  const map = { 167: "AFK: human-readable run markers", 169: "queue drains but the report lies" };
  assert.equal(decorate("AFK▶ #167 AFK: human-readable run markers\n", { map }), banner("▶ ISSUE #167 : AFK: human-readable run markers"));
  assert.equal(decorate("AFK✔ #167 closed\n", { map }), banner("✓ ISSUE #167 : AFK: human-readable run markers"));
  assert.equal(decorate("AFK⏸ #169 blocked\n", { map }), banner("⏸ ISSUE #169 : queue drains but the report lies — commented, skipped"));
});

test("#193 the new failed marker renders ✘ (map hit and miss)", () => {
  assert.equal(decorate("AFK✘ #42 failed\n", { map: { 42: "the issue that broke" } }), banner("✘ ISSUE #42 : the issue that broke"));
  assert.equal(decorate("AFK✘ #42 failedNow giving up for real\n", { map: { 42: "the issue that broke" } }), banner("✘ ISSUE #42 : the issue that broke"),
    "run-on safe like every other marker");
  assert.equal(decorate("AFK✘ #42 failed\n"), banner("✘ ISSUE #42 : [title unresolved]"));
});

test("#193 pick fallback (map miss): model text truncated at the first sentence terminator, note always attached", () => {
  assert.equal(
    decorate("AFK▶ #167 Fix the launcher. The rest of this sentence is prose that must never reach a banner\n"),
    banner("▶ ISSUE #167 : Fix the launcher [title unresolved]"),
    "cut at `. ` — the polluted remainder is never rendered",
  );
  assert.equal(
    decorate("AFK▶ #167 Fix the launcher: detailed plan follows about the sync merge and much more prose\n"),
    banner("▶ ISSUE #167 : Fix the launcher [title unresolved]"),
    "cut at `: `",
  );
  assert.equal(
    decorate(`AFK▶ #167 ${"x".repeat(80)}\n`),
    banner(`▶ ISSUE #167 : ${"x".repeat(72)} [title unresolved]`),
    "72-char cap wins over a far terminator — 'whichever first'",
  );
  assert.equal(
    decorate("AFK▶ #167 . dotted prose\n"),
    banner("▶ ISSUE #167 : [title unresolved]"),
    "a terminator at the start leaves nothing worth showing — note only, no junk",
  );
  assert.equal(
    decorate("AFK▶ #167\n"),
    banner("▶ ISSUE #167 : [title unresolved]"),
    "a bare marker (no title at all) still renders, note only",
  );
});

test("#193 close/blocked fallback (map miss): the status word is never mistaken for a title", () => {
  assert.equal(decorate("AFK✔ #167 closed\n"), banner("✓ ISSUE #167 : [title unresolved]"));
  assert.equal(decorate("AFK⏸ #169 blocked\n"), banner("⏸ ISSUE #169 : [title unresolved] — commented, skipped"));
});

test("#193 the iteration counter rides the next issue-start banner when a heartbeat has been seen", () => {
  const map = { 189: "Shared preflight inside main.mts" };
  assert.equal(
    decorate("Iteration 1/20\nAFK▶ #189 Shared preflight inside main.mts\n", { map }),
    banner("▶ ITERATION 1/20") + banner("iteration 1/20\n▶ ISSUE #189 : Shared preflight inside main.mts"),
    "the heartbeat keeps its own banner; the start pentad adds the counter line — one pentad, two payload lines",
  );
  assert.equal(
    decorate("AFK▶ #189 Shared preflight inside main.mts\n", { map }),
    banner("▶ ISSUE #189 : Shared preflight inside main.mts"),
    "no heartbeat seen → the iteration line is omitted",
  );
  assert.equal(
    decorate("Iteration 1/20\nIteration 2/20\nAFK▶ #189 x\n", { map }),
    banner("▶ ITERATION 1/20") + banner("▶ ITERATION 2/20") + banner("iteration 2/20\n▶ ISSUE #189 : Shared preflight inside main.mts"),
    "the LAST-seen heartbeat is the counter; the map hit supplies the title",
  );
  assert.equal(
    decorate("AFK▶ #189 a\nIteration 3/20\nAFK✔ #189 closed\n", { map: { 189: "t" } }),
    banner("▶ ISSUE #189 : t") + banner("▶ ITERATION 3/20") + banner("✓ ISSUE #189 : t"),
    "finish banners never carry the counter — one payload line, per the spec",
  );
});

test("#193 the standalone heartbeat banner is unchanged (the counter line is an addition, not a rewrite)", () => {
  assert.equal(decorate("Iteration 3/20\n"), banner("▶ ITERATION 3/20"));
});

test("#193 map format: tab-separated number→title; junk lines are skipped, an empty map is the fallback", () => {
  const mapfile = join(mkdtempSync(join(tmpdir(), "afklog-map-")), "titles.tsv");
  writeFileSync(mapfile, "189\treal title\nno-tab-line\n\n167\tanother\n");
  const args = ["-v", `titlemap=${mapfile}`, "-f", AWK];
  const r = spawnSync("awk", args, { input: "AFK✔ #189 closed\nAFK✔ #167 closed\n", encoding: "utf8" });
  rmSync(mapfile, { force: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, banner("✓ ISSUE #189 : real title") + banner("✓ ISSUE #167 : another"));
});
