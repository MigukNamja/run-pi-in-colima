// Seam: the degraded-mode ladder of the secure two-way Herdr channel (spec
// docs/specs/secure-herdr-channel.md §5, build ticket #67). The ladder ships
// as .sandcastle/herdr-ladder.mjs — written by bin/init-repo.sh as a sibling
// of the generated tui.mts, which constructs it right after the broker — so
// this suite drives the REAL shipped bytes: the template is extracted to a
// temp dir and dynamically imported (plain .mjs, zero deps), like
// test/herdrbroker.test.mjs and test/herdrworking.test.mjs.
//
// Spec bites asserted here (ticket #67 acceptance, offline half):
//   - tier sources: custom:pi-colima (broker, unchanged) vs the RENAMED
//     fallback custom:pi-colima-fallback (§5.1 — the Wiring 1 watcher
//     evolved, state only, never resume/session metadata);
//   - engage signal 1 (§5.2): the broker's upstream-failure hook engages the
//     fallback with the quiescent ordering pause → release(broker source) →
//     first fallback report (§5.3); re-firing is a no-op;
//   - engage signal 2 (§5.2): a FRESH `dead` channel-marker write engages;
//     the marker's construction-time content is a snapshot, not a signal
//     (the file persists across runs);
//   - engage signal 3 (§5.2/§3.2): no broker → the fallback runs from t0,
//     first report forced, and recovery is impossible by construction;
//   - broker tier: the fork is the single writer — the ladder sends nothing
//     until a signal (§5.3);
//   - fallback tier: change-driven idle/working reports only, its own
//     per-source timestamp-seq stream, strictly increasing (GT rule 3);
//   - recovery (§5.3/§5.4): needs listener-up (rebind on the baked
//     addr:port) + marker not dead + a passing herdr.sock probe, held for a
//     full stabilization window; release(fallback) happens BEFORE
//     broker.resume(); an unhealthy probe resets the window;
//   - teardown (§5.5): BOTH sources released, idempotent, timer cleared.
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const TPL = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "herdr-ladder.mjs.tpl");
const LIVE_MODULE = resolve(import.meta.dirname, "..", ".sandcastle", "herdr-ladder.mjs");
const PANE = "pane-ladder";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The module's template (single source of truth), written to a temp dir for
// dynamic import — one fresh module instance per test, no shared state.
function shippedModule(dir) {
  const p = join(dir, "herdr-ladder.mjs");
  writeFileSync(p, readFileSync(TPL, "utf8"));
  return p;
}

test("shipped module exists live, byte-identical to the installer template", () => {
  assert.ok(readFileSync(LIVE_MODULE).equals(readFileSync(TPL)), "the live .sandcastle copy must be the template's exact bytes");
});

// Harness: a temp dir (the marker file lives here), a controllable working()
// scrape, an event recorder standing in for the herdr CLI, and a fake broker
// exposing exactly the surface the ladder consumes.
function harness({ marker = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "herdrladder-"));
  const markerPath = join(dir, "channel-state");
  if (marker !== null) writeFileSync(markerPath, marker);
  const events = [];
  let workingState = false;
  let listening = true;
  const fakeBroker = {
    pause() {
      events.push("pause");
    },
    resume() {
      events.push("resume");
    },
    isListening() {
      return listening;
    },
    async rebind() {
      events.push("rebind");
      listening = true;
      return true;
    },
  };
  const run = (args) => {
    events.push(args.join(" "));
    return "";
  };
  return {
    dir,
    markerPath,
    events,
    fakeBroker,
    setWorking: (v) => {
      workingState = v;
    },
    setListening: (v) => {
      listening = v;
    },
    run,
    opts(extra = {}) {
      return {
        broker: fakeBroker, // tests override with undefined for engage signal 3
        paneId: PANE,
        socketPath: "", // no probe target unless a test provides one
        markerPath,
        working: () => workingState,
        run,
        log: (l) => events.push(`log ${l}`),
        pollMs: 15,
        stabilizeMs: 60,
        ...extra,
      };
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// NB: the fallback source string CONTAINS the broker source as a prefix, so
// every match anchors on the token that follows it (--agent).
const isReport = (e, src) => e.startsWith("pane report-agent") && e.includes(`--source ${src} --agent`);
const isRelease = (e, src) => e.startsWith("pane release-agent") && e.includes(`--source ${src} --agent`);
const reportsFor = (events, src) => events.filter((e) => isReport(e, src));
const seqOf = (line) => Number(line.match(/--seq (\d+)/)[1]);

// Real unix-socket server the recovery probe can connect to.
function probeTarget(dir, name = "probe.sock") {
  const path = join(dir, name);
  const server = net.createServer(() => {});
  return new Promise((res, rej) => {
    server.once("error", rej);
    server.listen(path, () => {
      server.removeListener("error", rej);
      res({ path, server });
    });
  });
}

test("§5.1 tier sources: the broker keeps custom:pi-colima; the fallback is the RENAMED Wiring 1 source", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrladder-mod-"))));
  assert.equal(mod.BROKER_SOURCE, "custom:pi-colima");
  assert.equal(mod.FALLBACK_SOURCE, "custom:pi-colima-fallback");
});

test("§5.2 signal 3: no broker → the fallback runs from t0 under the renamed source; recovery is impossible; teardown releases BOTH sources", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrladder-mod-"))));
  const h = harness();
  try {
    const ladder = mod.startHerdrLadder(h.opts({ broker: undefined }));
    assert.equal(ladder.tier(), "fallback");
    const reports = reportsFor(h.events, mod.FALLBACK_SOURCE);
    assert.equal(reports.length, 1, "exactly one forced first report at t0");
    assert.match(reports[0], /--state idle/, "t0 report is idle (no live session yet)");
    assert.match(reports[0], /--agent pi/, "the shared agent label rides every report");
    assert.ok(seqOf(reports[0]) > 1e12, "the fallback seq rides the Date.now() scale (GT rule 3)");
    assert.equal(reportsFor(h.events, mod.BROKER_SOURCE).length, 0, "the broker source is never written by the fallback");
    // Change-driven afterwards.
    h.setWorking(true);
    await sleep(80);
    const after = reportsFor(h.events, mod.FALLBACK_SOURCE);
    assert.equal(after.length, 2);
    assert.match(after[1], /--state working/);
    assert.ok(seqOf(after[1]) > seqOf(after[0]), "fallback seqs strictly increase (GT rule 3)");
    // No broker → the recovery gate must be unreachable even as ticks pass.
    await sleep(80);
    assert.equal(ladder.tier(), "fallback", "signal 3 has nothing to recover into (no channel env baked)");
    // Teardown: both sources, idempotent, timer dead.
    ladder.stop();
    ladder.stop();
    assert.equal(h.events.filter((e) => isRelease(e, mod.BROKER_SOURCE)).length, 1, "teardown releases the broker source too (§5.5: BOTH sources)");
    assert.equal(h.events.filter((e) => isRelease(e, mod.FALLBACK_SOURCE)).length, 1);
    h.setWorking(false);
    await sleep(60);
    assert.equal(reportsFor(h.events, mod.FALLBACK_SOURCE).length, 2, "no reports after stop — the poll timer is cleared");
  } finally {
    h.cleanup();
  }
});

test("§5.3 broker tier: the fork is the single writer — the ladder sends nothing until a signal", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrladder-mod-"))));
  const h = harness();
  try {
    const ladder = mod.startHerdrLadder(h.opts());
    assert.equal(ladder.tier(), "broker");
    h.setWorking(true);
    await sleep(80);
    assert.equal(reportsFor(h.events, mod.FALLBACK_SOURCE).length, 0, "no fallback reports while the broker tier is healthy");
    assert.equal(reportsFor(h.events, mod.BROKER_SOURCE).length, 0);
    assert.equal(h.events.includes("pause"), false, "no tier controls fire while healthy");
    ladder.stop();
    assert.equal(h.events.filter((e) => isRelease(e, mod.BROKER_SOURCE)).length, 1, "teardown releases BOTH sources (§5.5)");
    assert.equal(h.events.filter((e) => isRelease(e, mod.FALLBACK_SOURCE)).length, 1);
  } finally {
    h.cleanup();
  }
});

test("§5.2/§5.3 signal 1: upstream failure engages with quiescent ordering — pause → release(broker) → first fallback report; re-firing is a no-op", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrladder-mod-"))));
  const h = harness();
  try {
    const ladder = mod.startHerdrLadder(h.opts());
    h.setWorking(true); // the engage's first fallback report reflects the current scrape
    ladder.upstreamFailed();
    assert.equal(ladder.tier(), "fallback");
    const pauseIdx = h.events.indexOf("pause");
    const relIdx = h.events.findIndex((e) => isRelease(e, mod.BROKER_SOURCE));
    const repIdx = h.events.findIndex((e) => isReport(e, mod.FALLBACK_SOURCE));
    assert.ok(pauseIdx >= 0, "the broker writer must be quiesced (pause)");
    assert.ok(relIdx > pauseIdx, "the outgoing tier is released AFTER the pause (quiesce including release, §5.2)");
    assert.ok(repIdx > relIdx, "the incoming tier's first report comes only after the outgoing tier fully stopped (§5.3)");
    assert.match(h.events[repIdx], /--state working/);
    assert.ok(
      h.events.some((e) => e.startsWith("log TIER CHANGE broker->fallback (signal: upstream-failure)")),
      "every tier transition is audit-logged with its triggering signal (spec §7, #68)",
    );
    assert.ok(!h.events.includes("resume"), "no resume on engage");
    // Idempotence: every failed forward re-fires the hook — only the first transitions.
    const snapshot = h.events.length;
    ladder.upstreamFailed();
    assert.equal(h.events.length, snapshot, "engage is a one-way door — re-firing must be a no-op");
    assert.equal(h.events.filter((e) => isRelease(e, mod.BROKER_SOURCE)).length, 1, "the engage release is the only broker-source release");
    ladder.stop();
  } finally {
    h.cleanup();
  }
});

test("§5.2 signal 2: a FRESH dead marker engages; the construction-time snapshot never does; a fresh ok clears the flag", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrladder-mod-"))));
  const h1 = harness();
  try {
    const ladder1 = mod.startHerdrLadder(h1.opts());
    writeFileSync(h1.markerPath, "dead 1700000000000\n");
    await sleep(80);
    assert.equal(ladder1.tier(), "fallback", "a fresh dead write (bytes changed this run) must engage signal 2");
    ladder1.stop();
  } finally {
    h1.cleanup();
  }

  const h2 = harness({ marker: "dead 1700000000000\n" });
  try {
    const ladder2 = mod.startHerdrLadder(h2.opts());
    await sleep(80);
    assert.equal(ladder2.tier(), "broker", "the marker persists across runs — its construction-time content is a snapshot, not a signal");
    writeFileSync(h2.markerPath, "ok 1700000000001\n");
    await sleep(80);
    assert.equal(ladder2.tier(), "broker", "a fresh ok write clears the dead flag without engaging");
    writeFileSync(h2.markerPath, "dead 1700000000002\n");
    await sleep(80);
    assert.equal(ladder2.tier(), "fallback", "a fresh dead write after the ok engages");
    ladder2.stop();
  } finally {
    h2.cleanup();
  }
});

test("§5.1/§5.3 fallback tier: change-driven reports only — idle/working vocabulary, never metadata, per-source seq stream", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrladder-mod-"))));
  const h = harness();
  try {
    const ladder = mod.startHerdrLadder(h.opts());
    ladder.upstreamFailed(); // engage reports idle (no live session at t0 of the degrade)
    h.setWorking(true);
    await sleep(80);
    h.setWorking(true); // no change
    await sleep(50);
    let reports = reportsFor(h.events, mod.FALLBACK_SOURCE);
    assert.equal(reports.length, 2, "the engage's first report + one change-driven report; no duplicates while unchanged");
    assert.match(reports[1], /--state working/);
    h.setWorking(false);
    await sleep(80);
    reports = reportsFor(h.events, mod.FALLBACK_SOURCE);
    assert.equal(reports.length, 3);
    assert.match(reports[2], /--state idle/);
    for (const r of reports) {
      assert.match(r, /--state (idle|working) --seq/, "the fallback's state vocabulary is idle/working only (never blocked — it cannot know)");
      assert.ok(!r.includes("resume"), "the fallback never carries resume metadata (§5.1)");
      assert.ok(!r.includes("session"), "the fallback never carries session metadata (§5.1)");
    }
    const seqs = reports.map(seqOf);
    for (let i = 1; i < seqs.length; i++) assert.ok(seqs[i] > seqs[i - 1], "fallback seqs strictly increase (GT rule 3)");
    ladder.stop();
  } finally {
    h.cleanup();
  }
});

test("§5.3 recovery gate: without a passing herdr.sock probe the ladder never recovers (even listener-up + marker not dead)", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrladder-mod-"))));
  const h = harness();
  try {
    const ladder = mod.startHerdrLadder(h.opts({ stabilizeMs: 30 }));
    ladder.upstreamFailed(); // engage without a marker write — markerDead stays false
    await sleep(200);
    assert.equal(ladder.tier(), "fallback", "the probe fails (no socket path) → no recovery, ever");
    assert.ok(!h.events.includes("resume"), "the broker must never resume while unhealthy");
    ladder.stop();
  } finally {
    h.cleanup();
  }
});

test("§5.3/§5.4 recovery: rebind while down, then healthy + marker ok + stabilization → release(fallback) BEFORE resume", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrladder-mod-"))));
  const h = harness();
  const probe = await probeTarget(h.dir);
  try {
    // Start with the listener DOWN (the post-listen death scenario, §5.4).
    h.setListening(false);
    const ladder = mod.startHerdrLadder(h.opts({ socketPath: probe.path, stabilizeMs: 60 }));
    writeFileSync(h.markerPath, "dead 1700000000000\n");
    await sleep(80);
    assert.equal(ladder.tier(), "fallback");
    assert.ok(h.events.includes("rebind"), "the ladder must rebind the fork's baked addr:port while down (§5.4)");
    writeFileSync(h.markerPath, "ok 1700000000001\n"); // the fork's redial succeeded
    await sleep(250); // well past the stabilization window
    assert.equal(ladder.tier(), "broker", "recovery after the stabilization window");
    const resumeIdx = h.events.indexOf("resume");
    const relIdx = h.events.findIndex((e) => isRelease(e, mod.FALLBACK_SOURCE));
    assert.ok(relIdx >= 0, "the fallback source is released on recovery");
    assert.ok(resumeIdx > relIdx, "the fallback release must precede broker.resume() (§5.3: outgoing tier stops first)");
    assert.ok(
      h.events.some((e) => e.includes("TIER CHANGE fallback->broker")),
      "the recovery transition is audit-logged too (spec §7, #68)",
    );
    ladder.stop();
  } finally {
    probe.server.close();
    h.cleanup();
  }
});

test("§5.3 stabilization window: health must hold continuously — a reset restarts the window", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrladder-mod-"))));
  const h = harness();
  const probe = await probeTarget(h.dir, "probe-a.sock");
  try {
    const ladder = mod.startHerdrLadder(h.opts({ socketPath: probe.path, stabilizeMs: 120 }));
    ladder.upstreamFailed(); // engage; markerDead stays false
    await sleep(90); // candidacy opens, but the 120ms window has not elapsed
    assert.equal(ladder.tier(), "fallback");
    await new Promise((res) => probe.server.close(res)); // health gone; wait for the path to free
    await sleep(60); // a tick now fails the probe → candidacy reset
    assert.equal(ladder.tier(), "fallback", "health dropped before the window elapsed → no recovery");
    assert.ok(h.events.some((e) => e.startsWith("log recovery candidacy reset")), "the reset is logged");
    const probe2 = await probeTarget(h.dir, "probe-a.sock"); // health restored
    await sleep(350); // the FULL window again from the reset
    assert.equal(ladder.tier(), "broker", "recovery only after the full window following the reset");
    ladder.stop();
    probe2.server.close();
  } finally {
    h.cleanup();
  }
});

test("construction validates its required inputs", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrladder-mod-"))));
  const h = harness();
  try {
    assert.throws(() => mod.startHerdrLadder(h.opts({ paneId: "" })), /paneId, run and working are required/);
    assert.throws(() => mod.startHerdrLadder(h.opts({ run: undefined })), /paneId, run and working are required/);
    assert.throws(() => mod.startHerdrLadder(h.opts({ working: undefined })), /paneId, run and working are required/);
  } finally {
    h.cleanup();
  }
});
