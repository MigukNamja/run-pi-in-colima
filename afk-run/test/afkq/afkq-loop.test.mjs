import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nightState, ticketLoop } from "../../src/afkq/afkq-loop.mjs";
import { loopState } from "../../src/afkq/afkq-summary.mjs";
import { fakeGh } from "../afkqueue/afkqueue-fakes.mjs";

const ready = (n) => ({ number: n, title: `ticket ${n}`, labels: ["ready-for-agent"] });

function relabeledGh(inner) {
  return async (args) =>
    args[0] === "issue" && args[1] === "view"
      ? JSON.stringify({ state: "OPEN", labels: [{ name: "ready-for-human" }] })
      : inner(args);
}

function loopHarness(maxPasses) {
  const root = mkdtempSync(join(tmpdir(), "afkq-loop-"));
  const errOut = { lines: [], write: (s) => errOut.lines.push(s) };
  const stops = [];
  const stop = (stopReason, exitCode) => {
    stops.push({ stopReason, exitCode });
    return exitCode;
  };
  const args = {
    state: loopState(Date.now()),
    summary: { landed: 0, skipped: 0, absorbed: 0, failed: 0 },
    turn: { sessionRetries: 3 },
    tickets: { value: 0 },
    minutes: { value: 0 },
    floor: null,
    night: nightState({ startedAt: Date.now(), minutesValue: 0 }),
    now: () => Date.now(),
    ghFn: relabeledGh(fakeGh({ issues: [ready(1), ready(2), ready(3), ready(4), ready(5)] })),
    root,
    errOut,
    stop,
    outboxDir: join(root, "outbox"),
    maxPasses,
  };
  return { root, lines: errOut.lines, stops, args };
}

test("#1649 the queue loop stops at its safety bound when every pick is skipped and no stop action ever comes", async () => {
  const h = loopHarness(3);
  try {
    const exit = await ticketLoop(h.args);
    assert.equal(exit, 1);
    assert.equal(h.stops.length, 1);
    assert.equal(h.stops[0].exitCode, 1);
    assert.match(h.stops[0].stopReason, /ran 3 passes without a stop action — the safety bound fired/);
    const announced = new Set(h.lines.join("").match(/▶ ISSUE #\d+/g) ?? []);
    assert.equal(announced.size, 3, "each of the three passes skipped one ticket at the session-start gate");
    assert.deepEqual([...announced], ["▶ ISSUE #1", "▶ ISSUE #2", "▶ ISSUE #3"]);
  } finally {
    rmSync(h.root, { recursive: true, force: true });
  }
});

test("#1649 the same queue past the bound drains and stops clean — the bound is what changed the ending", async () => {
  const h = loopHarness(10);
  try {
    const exit = await ticketLoop(h.args);
    assert.equal(exit, 0);
    assert.equal(h.stops.length, 1);
    assert.match(h.stops[0].stopReason, /no unblocked, untried ticket/);
    const announced = new Set(h.lines.join("").match(/▶ ISSUE #\d+/g) ?? []);
    assert.equal(announced.size, 5, "all five tickets were skipped before the queue drained");
  } finally {
    rmSync(h.root, { recursive: true, force: true });
  }
});