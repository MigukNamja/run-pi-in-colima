import { after, test } from "node:test";
import assert from "node:assert/strict";
import { HAS_PERL, PERL_SETPGRP, LOGPATH } from "../harness/lib/afklivestub.mjs";
import { afkLiveHarness } from "../harness/lib/afkliveharness.mjs";
import { assertNoOrphanTail, count, seedHistory } from "../harness/lib/afkliveassert.mjs";

let bannersRunCache;
function bannersRun() {
  if (bannersRunCache) return bannersRunCache;
  const h = afkLiveHarness({ exit: "0" });
  seedHistory(h.dir);
  const r = h.run();
  const log = h.archive();
  bannersRunCache = { h, r, log };
  return bannersRunCache;
}
after(() => {
  if (bannersRunCache) bannersRunCache.h.cleanup();
});

test(
  "#571 e2e: the fixture launcher does not need setsid — macOS ships perl, not util-linux, and the archive must land anyway",
  { skip: HAS_PERL ? false : "perl is absent on this host" },
  () => {
    let h = null;
    let prev;
    try {
      prev = process.env.AFKLIVE_GROUP_LAUNCH;
      process.env.AFKLIVE_GROUP_LAUNCH = PERL_SETPGRP;
      h = afkLiveHarness({ exit: "0" });
      const r = h.run();
      assert.equal(r.status, 0, `the perl-setpgrp launcher must run the fixture to completion:\nstderr:\n${r.stderr}`);
      assert.match(h.archive(), /RUN END/, "the archived log is the finished run's — the rotation ran");
      assert.match(h.afklog(), /^◀ previous run archived to afk-\d{8}-\d{6}\.log at /m, "and the pointer line is the same as under setsid");
    } finally {
      if (prev === undefined) delete process.env.AFKLIVE_GROUP_LAUNCH;
      else process.env.AFKLIVE_GROUP_LAUNCH = prev;
      if (h) h.cleanup();
    }
  },
);

test("#186+#253 e2e: the successful run exits with the child's code and rotates the log to the archive pointer (#233 R4)", () => {
  const { h, r } = bannersRun();
  assert.equal(r.status, 0, `afk.sh must exit with the child's code; stderr: ${r.stderr}`);
  assert.match(h.afklog(), /^◀ previous run archived to afk-\d{8}-\d{6}\.log at /m, "the successful run must rotate the log to the pointer line");
});

test("#186+#253 e2e: pick, heartbeat and close banners land in the human log — the tracker title, not the model's raw marker (#193)", () => {
  const { log } = bannersRun();
  assert.ok(log.includes(`▶ ISSUE #186 : live banners reach the human log (tracker)`), `pick banner missing or title not the tracker's:\n${log}`);
  assert.ok(log.includes("▶ ITERATION 1/3"), `heartbeat banner missing:\n${log}`);
  assert.ok(log.includes("✓ ISSUE #186 : live banners reach the human log (tracker)"), `close banner missing (now tracker-titled, #193):\n${log}`);
});

test("#186+#253 e2e: the drained banner and the child-stream pointer line land in the human log, and the raw marker never renders", () => {
  const { log } = bannersRun();
  assert.ok(!log.includes("live banners reach the human log\n") || log.includes("▶ ISSUE #186 : live banners reach the human log (tracker)"), "the model's marker text must never render raw");
  assert.ok(log.includes("■ QUEUE DRAINED — agent signaled completion after 1 iteration(s)."), `drained banner missing:\n${log}`);
  assert.ok(log.includes(`raw run log: tail -F ${LOGPATH}`), `pointer line missing (child-stream chain):\n${log}`);
});

test("#186+#253 e2e: the per-run log's firehose never leaks into afk.log — prose, run header, sandbox status, bare start line", () => {
  const { log } = bannersRun();
  assert.ok(!log.includes("prose paragraph"), "a prose paragraph leaked from the per-run log into afk.log");
  assert.ok(!log.includes("--- Run started:"), "the run header leaked from the per-run log into afk.log");
  assert.ok(!log.includes("Setting up sandbox done"), "sandbox status leaked from the per-run log into afk.log");
  assert.ok(!log.includes("Agent started\n"), "the bare start line leaked from the per-run log into afk.log");
});

test("#186+#253 e2e: nothing from history replays — no historical issue numbers, no ghost iterations, no fallback artifacts", () => {
  const { log } = bannersRun();
  for (const n of ["#200", "#233"])
    assert.ok(!log.includes(n), `historical issue ${n} replayed into afk.log`);
  for (const ghost of ["▶ ITERATION 7/20", "▶ ITERATION 2/9", "after 7 iteration(s)", "after 9 iteration(s)", "dead-run prose", "[title unresolved]"])
    assert.ok(!log.includes(ghost), `replayed/fallback artifact in afk.log: ${ghost}`);
});

test("#186+#253 e2e: each banner kind appears exactly once in afk.log", () => {
  const { log } = bannersRun();
  assert.equal(count(log, "▶ ITERATION"), 1, "exactly one heartbeat banner");
  assert.equal(count(log, "■ QUEUE DRAINED"), 1, "exactly one drained banner");
  assert.equal(count(log, "▶ ISSUE #186"), 1, "exactly one pick banner");
  assert.equal(count(log, "✓ ISSUE #186"), 1, "exactly one close banner");
});

test("#186+#253 e2e: one run-end summary, no attribution banner, and the banners precede it", () => {
  const { log } = bannersRun();
  assert.equal(count(log, "■ RUN END"), 1, "exactly one run-end summary");
  assert.equal(count(log, "✔ ISSUE #186 CLOSED"), 0, "no attribution banner here — the stub commits nothing, so the report degrades to its no-commits wording");
  assert.ok(log.indexOf("▶ ISSUE #186") < log.indexOf("■ RUN END"), "banners must precede the run-end report");
});

test("#263 e2e: the console carries exactly one steady-state launch line and the three signals", () => {
  const { r } = bannersRun();
  assert.ok(r.stdout.includes("AFK run starting (image sandcastle:fixture-afk) — human log: .sandcastle/logs/afk.log"), "the ONE steady-state launch line (#263: the skip-build note, the old run-starting banner and the log pointer collapse into it)");
  for (const signal of ["▶ ISSUE #186 : live banners reach the human log (tracker)", "✓ ISSUE #186 : live banners reach the human log (tracker)", "■ RUN END"])
    assert.ok(r.stdout.includes(signal), `console is missing a signal: ${signal}`);
  assert.equal(count(r.stdout, "■ RUN END"), 1, "the report echoes to the console exactly once");
});

test("#263 e2e: the log-only firehose stays off the console, and no replayed artifact reaches it either", () => {
  const { r } = bannersRun();
  for (const logOnly of ["▶ ITERATION 1/3", "■ QUEUE DRAINED", "raw run log: tail -F", "agent branch:", "STUB-SLEEPING", "◀ previous run archived to", "prose paragraph"])
    assert.ok(!r.stdout.includes(logOnly), `log-only firehose reached the console: ${logOnly}`);
  for (const ghost of ["#200", "#233", "▶ ITERATION 7/20", "after 9 iteration(s)", "[title unresolved]"])
    assert.ok(!r.stdout.includes(ghost), `replayed/fallback artifact on the console: ${ghost}`);
});

test("#186 e2e: no orphan tail process is left behind", () => {
  const { h } = bannersRun();
  assert.doesNotThrow(() => assertNoOrphanTail(), "an orphaned tail outlived the launch");
});
