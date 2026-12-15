import { test } from "node:test";
import assert from "node:assert/strict";
import { evidenceFor, isWatchdogKill, readingOf, streamWatch } from "../../src/watchdogevidence.mjs";
import { watchdogSandbox } from "../../src/watchdogcapture.mjs";
import { watchdogNote } from "../../src/watchdogreport.mjs";
import { fakeProvider, watchdogSnapshot } from "./watchdogfixture.mjs";

test("#700: isWatchdogKill names both runner wordings and nothing else", () => {
  assert.equal(isWatchdogKill({ message: "Agent idle for 600 seconds without emitting any output" }), true);
  assert.equal(isWatchdogKill({ message: "no output received" }), true);
  assert.equal(isWatchdogKill({ message: "container exited 1" }), false);
});

test("#700: the stream clock timestamps the same onLine events that reset the runner's watchdog", async () => {
  const watch = streamWatch();
  const fake = fakeProvider();
  const wrapped = watchdogSandbox({ provider: fake.provider, watch, sample: async () => watchdogSnapshot() });
  const handle = wrapped.create({});
  const pending = handle.exec("agent", { onLine: () => {} });
  await Promise.resolve();
  assert.ok(watch.lastStreamAt !== null, "the wrapper timestamps a line before forwarding it");
  assert.equal(watch.activeExec(), 1);
  await handle.close();
  fake.finish();
  await pending;
  assert.equal(watch.snapshot?.agentFound, true, "a close while the agent exec is pending samples the sandbox");
  assert.equal(fake.closed(), true);
});

test("#700: a normal close settles the agent exec first and never samples", async () => {
  let sampled = false;
  const watch = streamWatch();
  const provider = {
    create: () => ({
      exec: () => Promise.resolve({ exitCode: 0 }),
      close: () => Promise.resolve(),
    }),
  };
  const wrapped = watchdogSandbox({ provider, watch, sample: async () => { sampled = true; return watchdogSnapshot(); } });
  const handle = wrapped.create({});
  await handle.exec("agent", { onLine: () => {} });
  await handle.close();
  assert.equal(sampled, false);
  assert.equal(watch.snapshot, null);
});

test("#700: a sample failure is recorded and never replaces the rejection or the close", async () => {
  const watch = streamWatch();
  let closed = false;
  const provider = {
    create: () => ({
      exec: () => new Promise(() => {}),
      close: () => { closed = true; return Promise.resolve(); },
    }),
  };
  const wrapped = watchdogSandbox({ provider, watch, sample: async () => { throw new Error("docker exec raced the teardown"); } });
  const handle = wrapped.create({});
  void handle.exec("agent", { onLine: () => {} });
  await handle.close();
  assert.equal(closed, true);
  assert.match(watch.sampleError, /raced the teardown/);
});

test("#700: evidence records elapsed silence from the stream line, or from the iteration start when no line arrived", () => {
  const watch = streamWatch({ now: () => 1000 });
  watch.startedAt = 500;
  watch.iterationStartedAt = 1000;
  watch.lastStreamAt = null;
  watch.closedAt = 601_000;
  const noLine = evidenceFor({ watch, rejected: new Error("Agent idle for 600 seconds"), floor: { secs: 420, wholeTreeSecs: 401, p3Secs: 200, p4Secs: 220, arithmetic: "200 + 220" } });
  assert.equal(noLine.idleSecs, 600);
  assert.equal(noLine.baselineAt, new Date(1000).toISOString());
  assert.equal(noLine.floor.wholeTreeSecs, 401);
  assert.equal(noLine.idleTimeoutSecs, 600);

  watch.lastStreamAt = 1001;
  const late = evidenceFor({ watch, rejected: new Error("Agent idle for 600 seconds") });
  assert.equal(late.idleSecs, 600);
  assert.equal(late.baselineAt, new Date(1001).toISOString());
});

test("#700: a non-watchdog rejection produces no capture", () => {
  const watch = streamWatch();
  watch.closedAt = 602_000;
  assert.equal(evidenceFor({ watch, rejected: new Error("image build failed") }), null);
});

test("#700: the reading names observations, never a diagnosis", () => {
  assert.equal(readingOf(null), "unobserved");
  assert.equal(readingOf(watchdogSnapshot({ agentFound: false })), "agent-not-observed");
  assert.equal(readingOf(watchdogSnapshot({ active: true })), "descendant-active");
  assert.equal(readingOf(watchdogSnapshot()), "no-activity-observed");
});

test("#700: the note states provenance and redacts secret-shaped arguments", () => {
  const watch = streamWatch({ now: () => 1 });
  watch.startedAt = 0;
  watch.iterationStartedAt = 0;
  watch.lastStreamAt = 0;
  watch.closedAt = 600_000;
  const secret = ["ghp", "abcdefghijklmnopqrstuvwx"].join("_");
  watch.lastToolCall = { name: "Bash", args: `curl -H 'Authorization: Bearer ${secret}'`, at: 1 };
  watch.snapshot = watchdogSnapshot({ active: true });
  const evidence = evidenceFor({ watch, rejected: new Error("Agent idle for 600 seconds"), ticket: 700, floor: { secs: 420, wholeTreeSecs: 401, p3Secs: 200, p4Secs: 220, arithmetic: "200 + 220" } });
  const note = watchdogNote({ evidence, artifactRel: ".sandcastle/logs/watchdog-x.json" });
  assert.match(note, /observation of the silence, not proof/);
  assert.ok(!note.includes(secret), "secret-shaped args never reach the comment");
  assert.match(note, /context, not a timeout recommendation/);
  assert.match(note, /same `onLine` reset/);
  assert.match(note, /\.sandcastle\/logs\/watchdog-x\.json/);
});

test("#1553: a throwing onLine callback is recorded on the watch and the exec still runs", async () => {
  const watch = streamWatch();
  const fake = fakeProvider();
  const wrapped = watchdogSandbox({ provider: fake.provider, watch, sample: async () => watchdogSnapshot() });
  const handle = wrapped.create({});
  const pending = handle.exec("agent", {
    onLine: () => {
      throw new Error("callback exploded");
    },
  });
  await Promise.resolve();
  assert.equal(watch.lineError, "callback exploded");
  assert.ok(watch.lastStreamAt !== null);
  fake.finish();
  assert.deepEqual(await pending, { exitCode: 0 });
});
