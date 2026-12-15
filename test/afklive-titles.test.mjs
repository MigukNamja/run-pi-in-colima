import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afkLiveHarness } from "../harness/lib/afkliveharness.mjs";

test("#193 e2e: the launcher writes the title map at launch and the banners carry the tracker's titles", () => {
  const h = afkLiveHarness({ exit: "0" });
  try {
    const r = h.run();
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const mapPath = join(h.dir, ".sandcastle", "logs", "titles.tsv");
    assert.ok(existsSync(mapPath), "the launch-scoped map file must exist after the fetch");
    assert.equal(readFileSync(mapPath, "utf8"), "186\tlive banners reach the human log (tracker)\n187\tlate banners still arrive live\n",
      "the map is the gh queue's number\\ttitle lines");
    const log = h.archive();
    assert.ok(log.includes("▶ ISSUE #186 : live banners reach the human log (tracker)"), `map hit renders the tracker title:\n${log}`);
  } finally {
    h.cleanup();
  }
});

test("#193 e2e: a failing gh never blocks or fails the launch — fallback banners, no map file", () => {
  const h = afkLiveHarness({ exit: "0", ghMode: "fail" });
  try {
    const r = h.run();
    assert.equal(r.status, 0, "a failed fetch must not fail the launch");
    assert.equal(existsSync(join(h.dir, ".sandcastle", "logs", "titles.tsv")), false, "a failed fetch leaves no map behind");
    const log = h.archive();
    assert.ok(log.includes("▶ ISSUE #186 : live banners reach the human log [title unresolved]"),
      `fallback: the model title, truncated, with the note:\n${log}`);
    assert.ok(log.includes("✓ ISSUE #186 : [title unresolved]"), `fallback close banner carries the note alone:\n${log}`);
    assert.ok(!log.includes("AFK▶"), "raw markers never leak into the human log");
  } finally {
    h.cleanup();
  }
});

test("#193 e2e: a HUNG gh cannot wedge the launch — the watchdog kills it, the run proceeds", () => {
  const h = afkLiveHarness({ exit: "0", ghMode: "hang", ghTimeout: "1" });
  try {
    const r = h.run();
    assert.equal(r.status, 0, "the bounded fetch must time out, not hang the launch");
    assert.equal(existsSync(join(h.dir, ".sandcastle", "logs", "titles.tsv")), false, "the killed fetch leaves no map");
  } finally {
    h.cleanup();
  }
});
