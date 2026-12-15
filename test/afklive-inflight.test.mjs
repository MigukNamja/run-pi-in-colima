import { after, test } from "node:test";
import assert from "node:assert/strict";
import { afkLiveHarness } from "../harness/lib/afkliveharness.mjs";
import { assertNoOrphanTail, count } from "../harness/lib/afkliveassert.mjs";

let inFlightRun;
const inFlight = async () => {
  if (inFlightRun) return inFlightRun;
  const h = afkLiveHarness({ pairDelay: "2.5", exit: "0", late: true });
  const proc = h.runAsync();
  let stdout = "";
  let stderr = "";
  const seen = new Map();
  const LAUNCH = "AFK run starting (image sandcastle:fixture-afk)";
  const MARKERS = [LAUNCH, "▶ ISSUE #186", "✓ ISSUE #186", "▶ ISSUE #187"];
  const mark = () => {
    for (const n of MARKERS) if (!seen.has(n) && stdout.includes(n)) seen.set(n, Date.now());
  };
  proc.stdout.setEncoding("utf8");
  proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", (d) => { stdout += d; mark(); });
  proc.stderr.on("data", (d) => { stderr += d; });
  const exitCode = await new Promise((resolve2, reject) => {
    proc.on("error", reject);
    proc.on("close", (c) => resolve2(c));
  });
  inFlightRun = { h, exitCode, seen, stdout, stderr, LAUNCH, log: h.archive(), afklog: h.afklog() };
  return inFlightRun;
};

after(() => inFlightRun?.h.cleanup());

test("#253+#263 e2e: signals reach the filtered console WHILE the run is in flight (async spawn)", async () => {
  const { exitCode, seen, stdout, stderr, LAUNCH } = await inFlight();
  assert.equal(exitCode, 0, `launcher must exit with the child's code; stderr: ${stderr}`);
  for (const n of [LAUNCH, "▶ ISSUE #186"])
    assert.ok(seen.has(n), `console never carried ${n}; stdout:\n${stdout}\nstderr:\n${stderr}`);
  const inFlightMs = seen.get("▶ ISSUE #186") - seen.get(LAUNCH);
  assert.ok(inFlightMs >= 0 && inFlightMs < 2500 * 0.8,
    `pick signal observed ${inFlightMs}ms after the launch line — the stub stays in flight for 2500ms, so this looks like post-run flush, not live arrival`);
  assert.ok(seen.has("▶ ISSUE #187"), `console never carried the late pick; stdout:\n${stdout}`);
  assert.ok(seen.get("▶ ISSUE #187") > seen.get("▶ ISSUE #186"), "the late pick must follow the first");
});

test("#253+#263 e2e: the human log keeps every byte and the log-only firehose stays off the console", async () => {
  const { log, stdout, afklog } = await inFlight();
  for (const signal of ["▶ ISSUE #186 : live banners reach the human log (tracker)", "✓ ISSUE #186 : live banners reach the human log (tracker)", "▶ ISSUE #187 : late banners still arrive live", "■ RUN END"])
    assert.ok(log.includes(signal) && stdout.includes(signal), `signal must land in BOTH sinks: ${signal}`);
  assert.equal(count(log, "■ RUN END"), 1, "report once in the log (stub commits nothing — the attribution-unavailable wording, fine)");
  assert.equal(count(stdout, "■ RUN END"), 1, "report once on the console");
  for (const logOnly of ["▶ ITERATION", "■ QUEUE DRAINED", "raw run log: tail -F", "agent branch:", "STUB-SLEEPING", "◀ previous run archived to"])
    assert.ok(!stdout.includes(logOnly), `log-only firehose reached the console: ${logOnly}`);
  assert.match(afklog, /^◀ previous run archived to afk-\d{8}-\d{6}\.log at /m, "the fresh log holds the pointer (log-only, #263)");
  assert.ok(!log.includes("[title unresolved]"), "no fallback noise in the log");
  assertNoOrphanTail();
});

let fusedRun;
const fused = async () => {
  if (fusedRun) return fusedRun;
  const h = afkLiveHarness({ pairDelay: "0.5", exit: "0", fused: true, fusedDelay: "1.5" });
  const proc = h.runAsync();
  let stdout = "";
  let stderr = "";
  const seen = new Map();
  const LAUNCH = "AFK run starting (image sandcastle:fixture-afk)";
  const PICK = "▶ ISSUE #188 : fused-marker banner lands live (tracker)";
  const CLOSE = "✓ ISSUE #188 : fused-marker banner lands live (tracker)";
  const MARKERS = [LAUNCH, PICK, CLOSE];
  const mark = () => {
    for (const n of MARKERS) if (!seen.has(n) && stdout.includes(n)) seen.set(n, Date.now());
  };
  proc.stdout.setEncoding("utf8");
  proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", (d) => { stdout += d; mark(); });
  proc.stderr.on("data", (d) => { stderr += d; });
  const exitCode = await new Promise((resolve2, reject) => {
    proc.on("error", reject);
    proc.on("close", (c) => resolve2(c));
  });
  fusedRun = { h, exitCode, seen, stdout, stderr, LAUNCH, PICK, CLOSE, log: h.archive() };
  return fusedRun;
};

after(() => fusedRun?.h.cleanup());

test("#266 e2e: a fused (unterminated) marker renders its banner WHILE the run is in flight (async spawn)", async () => {
  const { exitCode, seen, stdout, stderr, LAUNCH, PICK, CLOSE } = await fused();
  assert.equal(exitCode, 0, `launcher must exit with the child's code; stderr: ${stderr}`);
  for (const n of [LAUNCH, PICK, CLOSE])
    assert.ok(seen.has(n), `console never carried ${n}; stdout:\n${stdout}\nstderr:\n${stderr}`);
  const pickMs = seen.get(PICK) - seen.get(LAUNCH);
  assert.ok(pickMs >= 0 && pickMs < (0.5 + 1.5) * 1000 * 0.8,
    `fused pick observed ${pickMs}ms after the launch line — the stub stays in flight, so this looks like post-run flush, not live arrival`);
  const closeMs = seen.get(CLOSE) - seen.get(LAUNCH);
  assert.ok(closeMs > pickMs, "the fused close must follow the pick");
  assert.ok(closeMs < (0.5 + 1.5 + 0.4) * 1000, `fused close observed ${closeMs}ms after launch — past the stub's earliest exit, looks like end-of-turn flush`);
});

test("#266 e2e: a fused marker renders exactly once in both sinks and drops its remainder", async () => {
  const { log, stdout, PICK, CLOSE } = await fused();
  assert.equal(count(log, "▶ ISSUE #188"), 1, "exactly one pick banner in the log");
  assert.equal(count(log, "✓ ISSUE #188"), 1, "exactly one close banner in the log — no double render");
  assert.equal(count(stdout, PICK), 1, "exactly one pick signal on the console");
  assert.equal(count(stdout, CLOSE), 1, "exactly one close signal on the console");
  assert.ok(!log.includes("[title unresolved]"), "the tracker title is carried, no fallback noise");
  assert.ok(!log.includes("prose continues and then"), "the fused remainder stays dropped — select admits banners only");
  assert.ok(log.includes("▶ ITERATION 2/3"), "the tail stays live after the cut — the fused section's heartbeat decorates");
  assertNoOrphanTail();
});
