import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCoverageGate } from "../../src/afksync.mjs";
import { makeAfksyncrunnerFixture, runSync, plantCapture, greenGate } from "./afksyncrunner-kit.mjs";

test("#654 a capture step that fails is a refusal at the suite gate — no whole-tree pass is recorded", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: { ...greenGate, captureArgv: ["false"] } });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite");
    assert.match(stderr, /coverage capture \(the suite run under NODE_V8_COVERAGE \(failed\)\) did not produce a usable basis/);
    assert.match(stderr, /no capture, no landing, so the whole-tree pass is not recorded/);
    assert.equal(existsSync(join(h.dir, ".sandcastle", "last-suite-pass.json")), false, "a capture failure records no pass");
    assert.equal(h.rev("main"), mainBefore, "main was never touched");
  } finally {
    h.cleanup();
  }
});

test("#654 an lcov conversion that fails is a refusal — the capture never becomes the gate's basis", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { suiteGate: { ...greenGate, convertArgv: ["false"] } });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite");
    assert.match(stderr, /the lcov conversion \(node harness\/lib\/v8tolcov\.mjs\)\) did not produce a usable basis/);
    assert.match(r.detail, /the lcov conversion failed/, "the capture's why rides the refusal detail");
  } finally {
    h.cleanup();
  }
});

test("#696 a converter that refuses the record (exit 4) is a capture refusal, not a suite one — the hole is in the capture, not the code", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, {
      suiteGate: { ...greenGate, convertArgv: ["sh", "-c", "printf 'capture-defective: x\\n' >&2; exit 4"] },
    });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capture", "the refusal is classified capture, so the queue never spends a session repairing it");
    assert.match(r.detail, /the lcov conversion refused the record as defective/);
    assert.match(stderr, /defective rather than merely failed/);
    assert.match(stderr, /a module that ran cannot be uncovered/);
    assert.equal(existsSync(join(h.dir, ".sandcastle", "last-suite-pass.json")), false, "a defective capture records no pass");
    assert.equal(h.rev("main"), mainBefore);
  } finally {
    h.cleanup();
  }
});

test("#654 a capture that exits 0 but writes no lcov is a refusal, never a silent pass", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { suiteGate: { ...greenGate, captureArgv: ["true"], convertArgv: [] } });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite");
    assert.match(stderr, /the lcov conversion \(node harness\/lib\/v8tolcov\.mjs\)\) did not produce a usable basis/);
    assert.match(r.detail, /exited 0 but wrote no coverage\/js-lcov\.info/, "the produced-check's why rides the refusal detail");
  } finally {
    h.cleanup();
  }
});

test("#654 a capture basis that cannot be recorded is a refusal — the gate fails closed on its own plumbing", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    mkdirSync(join(h.dir, ".sandcastle", "logs"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "logs", "coverage-capture"), "a file where the capture directory must go\n");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "suite");
    assert.match(stderr, /recording the capture/);
  } finally {
    h.cleanup();
  }
});

test("#654 a misconfigured coverage gate refuses fail-closed, and the coverageGate option overrides the registry default", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, coverageGate: {} });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "coverage");
    assert.match(stderr, /the coverage gate is misconfigured \(no time bound\)/);
    assert.match(stderr, /fail closed/);
  } finally {
    h.cleanup();
  }
});

test("#654 a scorer that cannot run is a runner refusal, never a skip", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const tree = h.git(["rev-parse", "HEAD^{tree}"]).stdout.trim();
    plantCapture(h, tree);
    const chunks = [];
    const refusal = await runCoverageGate({ root: h.dir, tree, gateKeys: { tip: "t", head: "not-a-ref", tree }, gate: { timeoutSecs: 5 }, out: { write: (s) => chunks.push(s) } });
    assert.equal(refusal.kind, "coverage");
    assert.match(refusal.repair, /did not produce a usable verdict/);
    assert.match(refusal.detail, /produced no verdict/);
    assert.ok(!chunks.join("").includes("coverage pass,"), "no judged line is printed for a runner refusal");
  } finally {
    h.cleanup();
  }
});
