/**
 * Seam: the one gate record the generated launcher hands runQueue — a launch
 * driven by a record covering the whole vocabulary runs every gate the record
 * declares, and a key the vocabulary does not declare, or a gate passed beside
 * the record, refuses the launch instead of dropping the gate.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deepRequiredPath } from "../../src/afksync.mjs";
import { QUEUE_GATES } from "../../src/afkq/afkq-constants.mjs";
import { runQueue } from "../../src/afkqueue.mjs";
import { collector, fakeGh, fakeRun, fixture, greenGate, greenProbeSandbox, runQ } from "./afkqueue-helpers.mjs";

const MARKS = ".sandcastle/gate-marks.txt";

function gatesOf(h) {
  const mark = (name, extra) => ({ argv: ["sh", "-c", `echo ${name} >> ${join(h.dir, MARKS)}`], timeoutSecs: 5, ...extra });
  const commands = [];
  return {
    commands,
    record: {
      suiteGate: { ...greenGate, testArgv: ["sh", "-c", `echo suiteGate >> ${join(h.dir, MARKS)}`] },
      shapeGate: mark("shapeGate"),
      deepGate: { ...mark("deepGate"), minTickets: 1 },
      deepDefaults: { argv: ["true"], minTickets: 1, timeoutSecs: 5 },
      baselineGate: { ...mark("baselineGate"), targetSecs: 300 },
      probeGate: mark("probeGate"),
      probeSandbox: greenProbeSandbox(commands),
      gateStaging: true,
    },
  };
}

const marksOf = (h) => (existsSync(join(h.dir, MARKS)) ? readFileSync(join(h.dir, MARKS), "utf8") : "");

const oneTicket = () => fakeGh({ issues: [{ number: 260, title: "make close imply merged" }] });

test("#2113 a launch driven by the record runs every gate the record declares", async () => {
  const h = fixture();
  try {
    const { commands, record } = gatesOf(h);
    assert.deepEqual([...QUEUE_GATES].sort(), Object.keys(record).sort(), "the launch declares the whole vocabulary — a key missing from the record is a gate the night runs without");
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work")], []);
    const { r, err } = await runQ(h, { gh: oneTicket(), run, gates: record });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, err);
    const ran = marksOf(h);
    for (const name of ["suiteGate", "shapeGate", "baselineGate", "deepGate"]) {
      assert.match(ran, new RegExp(`^${name}$`, "m"), `${name} ran: the launcher declared it and the phase that reads it executed it`);
    }
    assert.ok(commands.length > 0, "the probe gate's argv is the container's command, so the sandbox ran exactly when the record declared a probe");
    assert.deepEqual(existsSync(deepRequiredPath(h.dir)) ? JSON.parse(readFileSync(deepRequiredPath(h.dir), "utf8")).minTickets : null, 1, "the deep gate's own threshold reached the marker the boundary reads back");
    assert.match(err, /gated green as a candidate over main@/, "gateStaging reached the boundary: the session was judged as a candidate, never landed by its own session");
    assert.notEqual(h.rev("main"), null, "the funnel's one landing carried the stack onto main");
  } finally {
    h.cleanup();
  }
});

test("#2113 the deep threshold arrives from deepDefaults when the record declares no deep gate", async () => {
  const h = fixture();
  try {
    const { commands, record } = gatesOf(h);
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work")], []);
    const { r, err } = await runQ(h, { gh: oneTicket(), run, gates: { ...record, deepGate: null, gateStaging: false } });
    assert.equal(r.exitCode, 0, err);
    assert.match(marksOf(h), /^shapeGate$/m, "the record still declares the gates that ran");
    assert.ok(commands.length > 0, "the probe ran off the record too");
    assert.deepEqual(existsSync(deepRequiredPath(h.dir)) ? JSON.parse(readFileSync(deepRequiredPath(h.dir), "utf8")).minTickets : null, 1, "deepDefaults is the threshold the night ran against");
    assert.doesNotMatch(err, /gated green as a candidate/, "with gateStaging off the boundary is the end-of-run sync, not the candidate gate");
  } finally {
    h.cleanup();
  }
});

test("#2113 a gate passed beside the record refuses the launch instead of dropping the gate", async () => {
  const h = fixture();
  try {
    const outC = collector();
    const call = (options) => runQueue({ repoRoot: h.dir, run: async () => ({ iterations: [] }), gh: oneTicket(), out: outC.stream, errOut: outC.stream, ...options });
    await assert.rejects(() => call({ gates: { suiteGate: greenGate }, suiteGate: greenGate }), /suiteGate.*now travel inside the one "gates" record/s);
    await assert.rejects(() => call({ gates: { suiteGate: greenGate, shapeGatez: greenGate } }), /shapeGatez.*the vocabulary does not declare/s);
    await assert.rejects(() => call({ gates: [] }), /reads every gate as absent/s);
  } finally {
    h.cleanup();
  }
});