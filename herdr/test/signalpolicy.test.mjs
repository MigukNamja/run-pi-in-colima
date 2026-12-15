import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { LADDER_SRC, herdrladderHarness, isRelease, reportsFor } from "./herdrladder-fixture.mjs";
import { armSignalPolicy } from "../src/herdr/herdr-signalpolicy.mjs";

const SIGNALPOLICY_SRC = resolve(import.meta.dirname, "..", "src", "herdr", "herdr-signalpolicy.mjs");

const mod = await import(LADDER_SRC);

const settle = () => new Promise((r) => setImmediate(r));

test("#1410 the ladder row composes through this folder's copy of signalpolicy.mjs: a trap stops the ladder without an exit", async () => {
  const t = new EventEmitter();
  t.exits = [];
  t.exit = (code) => t.exits.push(code);
  let stopped = 0;
  armSignalPolicy({ ...mod.LADDER_SIGNAL_POLICY, steps: [() => stopped++], onExit: () => stopped++, target: t });
  t.emit("SIGINT", "SIGINT");
  assert.equal(stopped, 1);
  t.emit("SIGINT", "SIGINT");
  assert.equal(stopped, 1, "the once guard swallows the second trap");
  t.emit("exit");
  assert.equal(stopped, 2, "the exit hook runs beside the traps");
  assert.deepEqual(t.exits, [], "the ladder declares no exit code");
  await settle();
});

test("#1410 this folder's copy answers the axes the ladder does not select — a sync exit, a deferred exit, a re-raise to the target pid", async () => {
  const t = new EventEmitter();
  t.pid = 77;
  t.exits = [];
  t.exit = (code) => t.exits.push(code);
  t.killed = [];
  t.kill = (pid, sig) => t.killed.push([pid, sig]);

  armSignalPolicy({ signals: ["SIGTERM"], steps: [], exitCodes: { SIGTERM: 143 }, target: t });
  t.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(t.exits, [143], "a non-deferred exit runs inline");

  armSignalPolicy({ signals: ["SIGTERM"], steps: [() => Promise.resolve()], exitCodes: { SIGTERM: 143 }, deferred: true, target: t });
  t.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(t.exits, [143], "a deferred exit has not run before its step settles");
  await settle();
  assert.deepEqual(t.exits, [143, 143], "a deferred exit runs once the step settles");

  armSignalPolicy({ signals: ["SIGTERM"], steps: [], reraise: "always", target: t });
  t.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(t.killed, [[77, "SIGTERM"]], "the re-raise reaches the target's own pid");
});

const withLadder = async (body) => {
  const h = herdrladderHarness();
  try {
    return await body(h, mod.startHerdrLadder(h.opts({ broker: undefined })));
  } finally {
    h.cleanup();
  }
};

test("#1410 the ladder arm declares its table row: INT/TERM only, no exit code, no re-raise", () => {
  assert.deepEqual(mod.LADDER_SIGNAL_POLICY, {
    signals: ["SIGINT", "SIGTERM"],
    once: true,
    disarm: false,
    deferred: false,
    reraise: "none",
    exitCodes: {},
  });
});

test("#1410 startHerdrLadder traps through the engine: a signal stops the ladder once and releases both sources once", async () => {
  await withLadder(async (h, ladder) => {
    assert.equal(ladder.tier(), "fallback");
    assert.equal(process.listenerCount("SIGINT"), 1, "the engine traps SIGINT once");
    assert.equal(process.listenerCount("SIGTERM"), 1, "the engine traps SIGTERM once");
    process.emit("SIGINT", "SIGINT");
    process.emit("SIGINT", "SIGINT");
    assert.equal(h.events.filter((e) => isRelease(e, mod.BROKER_SOURCE)).length, 1, "teardown releases the broker source too (§5.5)");
    assert.equal(h.events.filter((e) => isRelease(e, mod.FALLBACK_SOURCE)).length, 1, "the once guard stops the ladder on the first trap");
    ladder.stop();
    assert.equal(h.events.filter((e) => isRelease(e, mod.FALLBACK_SOURCE)).length, 1, "the handle's stop stays idempotent");
  });
});

test("#1410 SIGHUP is not in the ladder's signal set — a hangup leaves the ladder armed", async () => {
  await withLadder(async (h, ladder) => {
    assert.equal(process.listenerCount("SIGHUP"), 0, "SIGHUP is not trapped");
    process.emit("SIGHUP", "SIGHUP");
    assert.equal(h.events.filter((e) => isRelease(e, mod.BROKER_SOURCE)).length, 0);
    assert.equal(h.events.filter((e) => isRelease(e, mod.FALLBACK_SOURCE)).length, 0);
    ladder.stop();
  });
});

test("#1410 a SIGTERM trap stops the ladder without a report after it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  await withLadder(async (h, ladder) => {
    assert.ok(await reportsFor(h.events, mod.FALLBACK_SOURCE).length >= 1, "the fallback reports from t0");
    process.emit("SIGTERM", "SIGTERM");
    assert.equal(h.events.filter((e) => isRelease(e, mod.FALLBACK_SOURCE)).length, 1);
    t.mock.timers.tick(10_000);
    await settle();
    assert.equal(h.events.filter((e) => isRelease(e, mod.FALLBACK_SOURCE)).length, 1, "no release after the trap fired once");
  });
});

test("#1745 ensureStderrSink reopens a closed fd 2 onto /dev/null so a trapped signal exits by code, never SIGABRT", () => {
  const script = [
    `import { closeSync, fstatSync, writeSync } from "node:fs";`,
    `import { ensureStderrSink } from ${JSON.stringify(SIGNALPOLICY_SRC)};`,
    `closeSync(2);`,
    `ensureStderrSink();`,
    `fstatSync(2);`,
    `writeSync(2, "test\\n");`,
  ].join("\n");
  const child = spawnSync("node", ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(child.status, 0, `the child must exit 0 after ensureStderrSink reopens fd 2 (got status ${child.status})`);
});
