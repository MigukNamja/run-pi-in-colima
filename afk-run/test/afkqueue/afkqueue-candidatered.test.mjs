/**
 * candidate failures: container-only is noted and the night starts, host-side red stops before any session, the recorded pass is reused for unchanged keys
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultProbeGate, fixture, fakeGh, runQ,
  PROBE_GREEN_OUTPUT, PROBE_RED_OUTPUT, candidateRecordOf, plantCapture,
  candidateArtifactOf, onceRedShapeGate, censusHostGate, routedCensusSandbox,
} from "./afkqueue-helpers.mjs";

test("#604 a container-only candidate failure is noted, not a stop: the entry red is declared, the night's sessions start, and only a grown failing set may refuse a landing", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: regressed work");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_RED_OUTPUT),
      run: async () => { ran = true; return { iterations: [] }; },
    });
    assert.equal(r.exitCode, 0, `a noted entry red does not stop the night: ${err}`);
    assert.equal(ran, true, "the entry red is a note, not an entry block — a session starts");

    assert.match(err, /^==> AFK candidate: [0-9a-f]{7} · container red · host not-run · \d+s\+0s · diagnostic\n    failed: suite \(container-only\)$/m);
    assert.match(err, /the landing candidate is red on the entry tree \(suite \(container-only\)\) — this is noted, not a reason to stop/);
    assert.match(err, /a landing is refused only when the container's failing set grows beyond \{ steps: \[suite\], tests: \[[^\]]*\] \}/);
    const rec = candidateRecordOf(h);
    assert.equal(rec.verdicts.container, "red");
    assert.equal(rec.verdicts.host, "not-run");
    assert.ok(rec.host.why.includes("pre-empts"), "the record says why the host run did not happen");
    assert.equal(rec.budget.used, 1, "the container red costs one execution; the host run is not spent");
    assert.deepEqual(rec.failing, [{ step: "suite", bucket: "container-only", container: "fail", host: "not-run" }]);
    assert.deepEqual(rec.preExisting, []);

    assert.equal(gh.creates.length, 0, "no merge-blocked bug is filed for a red that the night is allowed to work through");
    const declared = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "known-container-red.json"), "utf8"));
    assert.equal(declared.source, "landing candidate", "the record says which phase declared the red");
    assert.deepEqual(declared.steps, ["suite"], "the declared baseline is the candidate tree's failing step set");
    assert.match(declared.decision, /a landing is refused if the container's failing set grows/);

    const artifact = candidateArtifactOf(h);
    assert.match(artifact, /new failures \(absent from the launch baseline and probe\): suite \(container-only\)/);
    assert.match(artifact, /host run \(system-full @host-macos\): `not-run`/);

    const report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    assert.match(report, /the entry red is noted, not a stop \(steps: suite, tests: vito\/back-end\)/);
  } finally { h.cleanup(); }
});

test("#604 a host-side candidate failure is red: the boundary's own executor refuses and the night stops before any session", async () => {
  const h = fixture();
  try {
    h.commitStaging("#7: stranded work");
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: { gitVersion: "git version 2.39.5", bashVersion: "4.4", installArgv: [], testArgv: ["false"], timeoutSecs: 5 },
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT),
      run: async () => { ran = true; return { iterations: [] }; },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "landing candidate red — no ticket session starts until the repair path has run");
    assert.equal(ran, false);

    assert.match(err, /^==> AFK candidate: [0-9a-f]{7} · container green · host red · \d+s\+\d+s · diagnostic\n    failed: suite \(host-only\)$/m);
    const rec = candidateRecordOf(h);
    assert.deepEqual(rec.verdicts, { container: "green", host: "red" });
    assert.equal(rec.budget.used, 2);
    assert.equal(rec.host.refusal.kind, "suite", "the host refusal is the boundary's own executor form");
    assert.equal(rec.host.census, null, "a refused host run records no census — the differential reads host not-run");
    assert.deepEqual(rec.failing, [{ step: "suite", bucket: "host-only", container: "not-run", host: "fail" }]);
    const create = gh.creates[0];
    assert.ok(create);
    assert.match(create.body, /landing candidate red/);
  } finally { h.cleanup(); }
});

test("#604 a recorded pass with unchanged keys is reused: the host run costs 0 executions and the record says so", async () => {
  const h = fixture();
  try {
    const stagingTip = h.commitStaging("#7: stranded work");
    const stagingTree = h.rev(`${stagingTip}^{tree}`);
    const mainTip = h.rev("main");
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), `${JSON.stringify({ tip: stagingTip, head: mainTip, tree: stagingTree, testedAt: "2026-01-01T00:00:00.000Z" }, null, 2)}\n`);
    plantCapture(h, stagingTree);
    const gh = fakeGh({ issues: [{ number: 7, title: "the work" }] });
    const suiteExecutions = [];
    const { r, err } = await runQ(h, {
      gh,
      shapeGate: onceRedShapeGate,
      suiteGate: censusHostGate(h),
      probeGate: defaultProbeGate({}),
      probeSandbox: routedCensusSandbox(PROBE_GREEN_OUTPUT, PROBE_GREEN_OUTPUT),
      run: async () => ({ iterations: [{ sessionId: "s1" }] }),
    });
    assert.equal(r.exitCode, 0);
    assert.match(err, /^==> AFK candidate: [0-9a-f]{7} · container green · host green · \d+s\+0s · diagnostic\n    host pass reused$/m);
    const rec = candidateRecordOf(h);
    assert.equal(rec.host.reused, true);
    assert.equal(rec.host.durationSecs, 0);
    assert.equal(rec.host.census.suite.outcome, "pass", "the reuse stands in for a host census over the container's step set");
    assert.equal(rec.budget.used, 1, "the reused pass costs no whole-tree execution");
    assert.deepEqual(rec.failing, []);
    assert.equal(suiteExecutions.length, 0, "the whole-tree gate never ran — both the candidate and the landing reused the recorded pass");
    assert.equal(existsSync(join(h.dir, ".sandcastle", "logs", "suite-count")), false, "the gate's counter file was never created");
    assert.match(candidateArtifactOf(h), /reused, 0 executions/);
  } finally { h.cleanup(); }
});
