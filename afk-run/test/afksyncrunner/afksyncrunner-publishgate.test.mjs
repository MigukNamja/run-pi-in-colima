import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { readEgressDenyPlan } from "../../src/afksync.mjs";
import { BRANCH, fixture, runSync, plantCapture, greenGate, stderrOf, syncedSuiteGate } from "./afksyncrunner-kit.mjs";
import { EGRESS_STUB_PLAN, writeEgressStub, egressProbeFixture } from "./afksyncrunner-kit2.mjs";

test("#586 a publish gate that throws refuses as unknown: the host branch is untouched and the repair says so", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, installArgv: [42] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "unknown", `stderr: ${stderr}`);
    assert.match(stderr, /a publish gate failed unexpectedly/);
    assert.match(stderr, /the host branch was left untouched; the refusal stands/);
    assert.equal(h.rev("main"), mainBefore, "the fail-closed path never publishes");
    assert.equal(h.rev(BRANCH), tip, "the run's commits stay on the staging branch");
  } finally {
    h.cleanup();
  }
});

test("#568: the landing refuses when the tree's egress deny has no mechanism — kind capability, nothing lands, the branch kept", async () => {
  const h = fixture();
  try {
    writeEgressStub(h.dir, { mode: "none", mechanism: null, probe: { unshare: "stubbed: no unshare", docker: "stubbed: no docker", image: null } });
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "stub the deny seam"]);
    const tip = h.commitOn();
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "capability");
    assert.equal(r.deleted, false);
    assert.equal(h.rev("main"), mainBefore, "host HEAD unchanged — nothing reached main");
    assert.equal(h.rev(BRANCH), tip, "the commits stay on the staging branch");
    assert.match(stderr, /subprocess egress deny \(#568\)/);
    assert.match(stderr, /no deny mechanism is available here \(unshare: stubbed: no unshare; docker: stubbed: no docker\)/);
    assert.match(stderr, /install a mechanism/, "the guide names the repair, never a bypass");
  } finally {
    h.cleanup();
  }
});

test("#568: the landing wraps the gate in the deny CLI's exec and passes the plan through unchanged", async () => {
  const h = fixture();
  try {
    writeEgressStub(h.dir, EGRESS_STUB_PLAN);
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "stub the deny seam"]);
    const tip = h.commitOn();
    plantCapture(h, h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim());
    rmSync(join(h.dir, "egress-trace.jsonl"), { force: true });
    const { r } = await runSync(h, { suiteGate: { installArgv: [], testArgv: ["true"], captureArgv: [], timeoutSecs: 7 } });
    assert.equal(r.outcome, "synced", stderrOf(r));
    const trace = readFileSync(join(h.dir, "egress-trace.jsonl"), "utf8").trim().split("\n");
    assert.equal(trace.length, 1, "the gate ran exactly once, under one deny exec");
    const argv = JSON.parse(trace[0]);
    assert.equal(argv[0], "exec");
    assert.equal(argv[1], "--plan");
    assert.deepEqual(JSON.parse(argv[2]), EGRESS_STUB_PLAN, "the plan reaches the exec unchanged");
    assert.equal(argv[3], "--");
    assert.deepEqual(argv.slice(4), ["true"], "the gate's own argv rides behind the separator");
  } finally {
    h.cleanup();
  }
});

test("#568: a marker or opt-out plan wraps nothing — the gate runs bare under an outer deny", async () => {
  const h = fixture();
  try {
    writeEgressStub(h.dir, { mode: "optout", mechanism: null, probe: {} });
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "stub the deny seam"]);
    const tip = h.commitOn();
    plantCapture(h, h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim());
    rmSync(join(h.dir, "egress-trace.jsonl"), { force: true });
    const { r } = await runSync(h, { suiteGate: { installArgv: [], testArgv: ["true"], captureArgv: [], timeoutSecs: 7 } });
    assert.equal(r.outcome, "synced", stderrOf(r));
    assert.ok(!existsSync(join(h.dir, "egress-trace.jsonl")), "the deny CLI never execs — no nested wrap");
  } finally {
    h.cleanup();
  }
});

test("#652 a worktree that is gone is a named fail-closed refusal, never the absent-deny path that unwraps the gate", () => {
  const f = egressProbeFixture("process.exit(2);\n");
  try {
    rmSync(f.wt, { recursive: true, force: true });
    const deny = readEgressDenyPlan(f.wt);
    assert.notEqual(deny.absent, true, "the absent path would run the gate with the deny unwrapped — a gone worktree must refuse instead");
    assert.equal(deny.spawn, true);
    assert.match(deny.error, /throwaway worktree was gone/);
    assert.ok(deny.facts.includes(`cwd ${f.wt}: gone`), `the facts name the worktree as the false one: ${deny.facts}`);
    assert.ok(deny.facts.includes(`interpreter ${process.execPath}: present`), `the facts name the live interpreter beside it: ${deny.facts}`);
    assert.match(deny.facts, /node v\d+\./, "the facts carry the node version the probe would have run under");
  } finally {
    f.done();
  }
});

test("#652 an interpreter that does not resolve is named with the worktree still present — the bare ENOENT the boundary reported", () => {
  const f = egressProbeFixture("process.stdout.write('{\"mode\":\"none\"}\\n');\n");
  try {
    const missing = join(f.dir, "no-such-interpreter", "node");
    const deny = readEgressDenyPlan(f.wt, missing);
    assert.notEqual(deny.absent, true, "the deny script is present — the probe must be attempted, not skipped");
    assert.equal(deny.spawn, true);
    assert.match(deny.error, /^ENOENT — the probe's spawn never ran a process$/, `the errno rides with the fact that no process started: ${deny.error}`);
    assert.ok(deny.facts.includes(`cwd ${f.wt}: present`), "the worktree is exonerated by name, not by inference");
    assert.ok(deny.facts.includes(`interpreter ${missing}: missing`), `the interpreter is the named false fact: ${deny.facts}`);
  } finally {
    f.done();
  }
});

test("#652 a live worktree and a live interpreter still read the plan, and the exec wrap uses the interpreter the probe used", () => {
  const f = egressProbeFixture("if (process.argv[2] === 'plan') process.stdout.write('{\"mode\":\"unshare\"}\\n');\n");
  try {
    const deny = readEgressDenyPlan(f.wt);
    assert.equal(deny.plan.mode, "unshare");
    assert.equal(deny.execPath, process.execPath, "the probe records the interpreter it ran under, so the exec wrap cannot drift from it");
  } finally {
    f.done();
  }
});

test("#652 a worktree that ships no deny CLI keeps the #568 seam's absent reading — the gate runs bare, unchanged", () => {
  const f = egressProbeFixture(null);
  try {
    assert.deepEqual(readEgressDenyPlan(f.wt), { absent: true });
  } finally {
    f.done();
  }
});
