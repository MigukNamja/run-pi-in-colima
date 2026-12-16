import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { armSignalPolicy } from "../../src/signalpolicy.mjs";
import { TRAP_SIGNAL_POLICY, installTrapCleanup } from "../../src/afklock.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const COPIES = [
  "afk-run/src/signalpolicy.mjs",
  ".sandcastle/signalpolicy.mjs",
];
const SEAMS = [
  "credential-proxy/src/proxylifecycle/proxylifecycle-signalpolicy.mjs",
  "herdr/src/herdr/herdr-signalpolicy.mjs",
  ".sandcastle/herdr/herdr-signalpolicy.mjs",
  ".sandcastle/proxylifecycle/proxylifecycle-signalpolicy.mjs",
];

const fakeTarget = () => {
  const t = new EventEmitter();
  t.pid = 77;
  t.killed = [];
  t.kill = (pid, sig) => t.killed.push([pid, sig]);
  t.exits = [];
  t.exit = (code) => t.exits.push(code);
  return t;
};

test("#2173 signalpolicy.mjs — the shipped full copy is byte-identical, afk-run/src owns the definition, and all four seams forward it", async () => {
  const digests = COPIES.map((rel) => createHash("sha256").update(readFileSync(resolve(ROOT, rel))).digest("hex"));
  assert.ok(digests.every((d) => d === digests[0]), "every full copy of signalpolicy.mjs must hash equal to the afk-run/src definition");
  const shared = await import("../../src/signalpolicy.mjs");
  const shipped = await import(pathToFileURL(resolve(ROOT, ".sandcastle/signalpolicy.mjs")).href);
  const names = Object.keys(shared);
  assert.ok(names.length > 0, "afk-run/src/signalpolicy.mjs exports nothing, so a seam forwarding it would pass the identity checks below while carrying no engine");
  assert.deepEqual(Object.keys(shipped).sort(), [...names].sort(), ".sandcastle/signalpolicy.mjs must forward every symbol afk-run/src/signalpolicy.mjs exports");
  for (const rel of SEAMS) {
    const base = rel.startsWith(".sandcastle/") ? shipped : shared;
    const seam = await import(pathToFileURL(resolve(ROOT, rel)).href);
    for (const name of names) assert.equal(seam[name], base[name], `${rel} must forward ${name} rather than carry a second definition of it`);
  }
});

test("the engine traps exactly the declared signals and hands the signal to each step", () => {
  const t = fakeTarget();
  const seen = [];
  armSignalPolicy({ signals: ["SIGINT", "SIGTERM"], steps: [(sig) => seen.push(sig)], target: t });
  for (const sig of ["SIGINT", "SIGTERM"]) assert.equal(t.listenerCount(sig), 1, sig);
  assert.equal(t.listenerCount("SIGHUP"), 0);
  t.emit("SIGINT", "SIGINT");
  assert.deepEqual(seen, ["SIGINT"]);
});

test("once 'per-signal' guards each signal independently — an earlier trap does not swallow a later one's declared exit", () => {
  const t = fakeTarget();
  const seen = [];
  armSignalPolicy({ signals: ["SIGINT", "SIGHUP"], steps: [(sig) => seen.push(sig)], once: "per-signal", exitCodes: { SIGHUP: 129 }, target: t });
  t.emit("SIGINT", "SIGINT");
  t.emit("SIGHUP", "SIGHUP");
  t.emit("SIGINT", "SIGINT");
  assert.deepEqual(seen, ["SIGINT", "SIGHUP"], "each signal runs its steps once, and only once");
  assert.deepEqual(t.exits, [129]);
});

test("once swallows the second trap and disarm detaches every declared signal", () => {
  const t = fakeTarget();
  let ran = 0;
  const detach = armSignalPolicy({ signals: ["SIGINT", "SIGTERM"], steps: [() => ran++], disarm: true, target: t });
  t.emit("SIGINT", "SIGINT");
  t.emit("SIGINT", "SIGINT");
  assert.equal(ran, 1, "the once guard runs the steps exactly once");
  assert.equal(t.listenerCount("SIGINT"), 0);
  assert.equal(t.listenerCount("SIGTERM"), 0);
  assert.equal(typeof detach, "function");
});

test("disarm:false leaves the trap armed — the once guard is the engine's, the listeners stay", () => {
  const t = fakeTarget();
  let ran = 0;
  armSignalPolicy({ signals: ["SIGINT"], steps: [() => ran++], disarm: false, target: t });
  t.emit("SIGINT", "SIGINT");
  t.emit("SIGINT", "SIGINT");
  assert.equal(ran, 1);
  assert.equal(t.listenerCount("SIGINT"), 1);
});

test("reraise always re-raises on the target whatever else listens — a bare emit still re-raises the trapped signal", () => {
  const t = fakeTarget();
  t.on("SIGINT", () => {});
  armSignalPolicy({ signals: ["SIGINT"], steps: [() => {}], reraise: "always", target: t });
  t.emit("SIGINT", "SIGINT");
  assert.deepEqual(t.killed, [[77, "SIGINT"]]);
  const bare = fakeTarget();
  armSignalPolicy({ signals: ["SIGINT"], steps: [() => {}], reraise: "always", target: bare });
  bare.emit("SIGINT");
  assert.deepEqual(bare.killed, [[77, "SIGINT"]], "the trapped signal's own name rides the re-raise");
});

test("reraise last re-raises only when no other listener remains, and never on a non-signal event", () => {
  const crowded = fakeTarget();
  crowded.on("SIGINT", () => {});
  armSignalPolicy({ signals: ["SIGINT"], steps: [() => {}], reraise: "last", target: crowded });
  crowded.emit("SIGINT", "SIGINT");
  assert.deepEqual(crowded.killed, []);

  const quiet = fakeTarget();
  armSignalPolicy({ signals: ["SIGINT"], steps: [() => {}], reraise: "last", target: quiet });
  quiet.emit("SIGINT");
  assert.deepEqual(quiet.killed, [], "a non-string event carries no signal to re-raise");

  const alone = fakeTarget();
  armSignalPolicy({ signals: ["SIGINT"], steps: [() => {}], reraise: "last", target: alone });
  alone.emit("SIGINT", "SIGINT");
  assert.deepEqual(alone.killed, [[77, "SIGINT"]]);
});

test("reraise none never touches the target", () => {
  const t = fakeTarget();
  armSignalPolicy({ signals: ["SIGINT"], steps: [() => {}], reraise: "none", target: t });
  t.emit("SIGINT", "SIGINT");
  assert.deepEqual(t.killed, []);
});

test("a declared exit code exits synchronously when the arm is not deferred", () => {
  const t = fakeTarget();
  armSignalPolicy({ signals: ["SIGHUP"], steps: [() => {}], exitCodes: { SIGHUP: 129 }, target: t });
  t.emit("SIGHUP", "SIGHUP");
  assert.deepEqual(t.exits, [129], "the exit happens inside the handler, not a microtask away");
});

test("a deferred arm exits only after the teardown settles", async () => {
  const t = fakeTarget();
  let release;
  const gate = new Promise((r) => { release = r; });
  armSignalPolicy({ signals: ["SIGHUP"], steps: [() => gate], deferred: true, exitCodes: { SIGHUP: 129 }, target: t });
  t.emit("SIGHUP", "SIGHUP");
  assert.deepEqual(t.exits, []);
  release();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(t.exits, [129]);
});

test("a deferred teardown that rejects still exits with its code — the rejection is swallowed", async () => {
  const t = fakeTarget();
  armSignalPolicy({ signals: ["SIGHUP"], steps: [() => Promise.reject(new Error("gone"))], deferred: true, exitCodes: { SIGHUP: 129 }, target: t });
  t.emit("SIGHUP", "SIGHUP");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(t.exits, [129]);
});

test("onExit rides the target's exit event beside the signal traps", () => {
  const t = fakeTarget();
  let exited = 0;
  armSignalPolicy({ signals: ["SIGINT"], steps: [() => {}], onExit: () => exited++, target: t });
  t.emit("exit");
  assert.equal(exited, 1);
});

test("#1410 the afklock trap arm declares its table row", () => {
  assert.deepEqual(TRAP_SIGNAL_POLICY, {
    signals: ["SIGINT", "SIGTERM", "SIGHUP"],
    once: true,
    disarm: false,
    deferred: false,
    reraise: "none",
    exitCodes: { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 },
  });
});

test("#1410 installTrapCleanup traps through the engine: one release, then the declared exit code", (t) => {
  const realExit = process.exit;
  const exits = [];
  process.exit = (code) => exits.push(code);
  let released = 0;
  const release = () => released++;
  t.after(() => {
    process.exit = realExit;
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.removeAllListeners(sig);
    process.removeListener("exit", release);
  });
  installTrapCleanup(release);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) assert.equal(process.listenerCount(sig), 1, sig);
  process.emit("SIGINT", "SIGINT");
  assert.equal(released, 1);
  assert.deepEqual(exits, [130]);
  process.emit("SIGHUP", "SIGHUP");
  assert.equal(released, 1, "the once guard swallows the second trap");
  assert.deepEqual(exits, [130]);
});
