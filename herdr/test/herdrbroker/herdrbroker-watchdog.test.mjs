import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sleep, waitFor, startBroker, WD_A, WD_EXISTS, WD_DAEMON_DOWN, wdRemoved, fakeInspect, removalFixture } from "./herdrbroker-fixture.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("classifyInspectOutcome: exit 0 is exists, No-such-object stderr is removed, everything else (daemon down, spawn failure, timeout, junk) is error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.equal(mod.classifyInspectOutcome({ code: 0, stderr: "" }), "exists");
    assert.equal(mod.classifyInspectOutcome({ code: 0, stderr: "junk noise on stderr" }), "exists");
    assert.equal(mod.classifyInspectOutcome({ code: 1, stderr: `Error: No such object: ${WD_A}` }), "removed");
    assert.equal(mod.classifyInspectOutcome(WD_DAEMON_DOWN), "error");
    assert.equal(mod.classifyInspectOutcome({ code: null, stderr: "" }), "error");
    assert.equal(mod.classifyInspectOutcome({ code: 1, stderr: "No such object", timedOut: true }), "error");
    assert.equal(mod.classifyInspectOutcome(undefined), "error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: two consecutive No-such-object inspections stop the broker once, then quiet (timer cleared, no further probes)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect((n, id) => wdRemoved(id));
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => !broker.isListening()), "the second consecutive removal verdict stops the broker");
      assert.equal(fake.calls.length, 2, "exactly two probes fired");
      assert.deepEqual(fake.calls, [WD_A, WD_A]);
      assert.equal(logLines.filter((l) => l.includes("confirmed removed")).length, 1, "one loud stop line");
      await sleep(90);
      assert.equal(fake.calls.length, 2, "no probes after the stop — the watchdog timer is cleared");
      assert.equal(broker.isListening(), false);
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: removed then daemon-unreachable stays kept after one strike — only consecutive removals count", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect([wdRemoved(WD_A), WD_DAEMON_DOWN, wdRemoved(WD_A), wdRemoved(WD_A)]);
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 2));
      assert.equal(broker.isListening(), true, "removed + ambiguous error = kept (the strike must be consecutive)");
      assert.ok(await waitFor(() => !broker.isListening()), "the next two consecutive removals stop it");
      assert.equal(fake.calls.length, 4, "the stop lands exactly on the fourth probe");
      assert.ok(logLines.some((l) => l.includes("confirmed removed")));
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: an existing container keeps the broker and the polling alive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect(() => WD_EXISTS);
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 3), `probes continue while the container exists (got ${fake.calls.length})`);
      assert.equal(broker.isListening(), true);
      assert.equal(logLines.filter((l) => l.includes("STOPPED")).length, 0);
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: daemon-unreachable keeps the broker (absence of proof is not removal — a stopped container stays resumable)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect(() => WD_DAEMON_DOWN);
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 3), `probing continues through ambiguity (got ${fake.calls.length})`);
      assert.equal(broker.isListening(), true);
      assert.equal(logLines.filter((l) => l.includes("STOPPED")).length, 0);
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
