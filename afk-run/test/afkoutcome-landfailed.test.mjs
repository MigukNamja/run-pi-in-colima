/**
 * #931: landFailedSessionWork and its refused-outcome cleanup — what a failed session's committed work does at the boundary, on real git fixtures
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { landFailedSessionWork } from "../src/afkoutcome.mjs";
import { STAGING_BRANCH } from "../src/afksync.mjs";

const shapeGate = { argv: ["true"], timeoutSecs: 5 };
const green = { gitVersion: "git version 2.39.5", bashVersion: "5.2.15", installArgv: [], testArgv: ["true"], captureArgv: ["node", "fake-capture.cjs"], timeoutSecs: 5 };
const shapeNaming = { argv: ["node", "-e", "console.log('path: src/a.txt'); process.exit(1)"], timeoutSecs: 5 };

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "afkoutcome-"));
  const git = (args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r;
  };
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, ".gitignore"), "bin/\n.sandcastle/\ntmp/\n");
  writeFileSync(join(dir, "bin", "lib", "afksync.sh"), "#!/usr/bin/env bash\nexit 1\n");
  copyFileSync(join(import.meta.dirname, "fake-capture.cjs"), join(dir, "fake-capture.cjs"));
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  const rev = (ref) => git(["rev-parse", ref]).stdout.trim();
  const stage = (file) => {
    git(["checkout", "-q", "-B", STAGING_BRANCH, "main"]);
    writeFileSync(join(dir, file), "work\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", `change ${file}`]);
    git(["checkout", "-q", "main"]);
  };
  return { dir, rev, stage, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function land(h, { mode = "ticket", gateStaging = true, gates = {}, startTip = null, state = {} } = {}) {
  const lines = [];
  const full = { repairFailures: 0, consecutiveFailures: 0, consecutiveRefusals: 0, retryAttempts: 0, ...state };
  const summary = { failed: 0, landed: 0, skipped: 0 };
  const next = await landFailedSessionWork({
    action: { pick: { issue: { number: 931 } } },
    mode,
    state: full,
    summary,
    syncArgs: { repoRoot: h.dir, gateStaging, shapeGate, suiteGate: green, ...gates, out: { write() {} } },
    errOut: { write: (l) => lines.push(l) },
    stopReason: "the session failed",
    detail: "session detail",
    startTip,
    turn: { errOut: { write: (l) => lines.push(l) }, ghFn: null, root: h.dir, night: { parkedTonight: [] } },
  });
  return { next, state: full, summary, text: lines.join("") };
}

test("#931 work that stages green lands: the queue moves on and the failure counters reset", async () => {
  const h = fixture();
  try {
    h.stage("a.txt");
    const r = await land(h, { state: { consecutiveFailures: 2, strand: { ticket: 1 } } });
    assert.deepEqual(r.next, { next: "continue" });
    assert.equal(r.summary.landed, 1);
    assert.equal(r.state.consecutiveFailures, 0);
    assert.equal(r.state.strand, null);
    assert.match(r.text, /the session failed — the work the session did commit landed anyway/);
  } finally {
    h.cleanup();
  }
});

test("#931 a session that committed nothing is unlanded", async () => {
  const h = fixture();
  try {
    const r = await land(h);
    assert.deepEqual(r.next, { next: "unlanded" });
    assert.equal(r.summary.landed, 0);
  } finally {
    h.cleanup();
  }
});

test("#931 without gate staging the end-of-run sync's host preflight refusal stops the night and counts a non-ticket repair failure", async () => {
  const h = fixture();
  try {
    h.stage("a.txt");
    const r = await land(h, { mode: "repair", gateStaging: false });
    assert.equal(r.next.next, "stop");
    assert.equal(r.next.exitCode, 1);
    assert.match(r.next.stopReason, /host-environmental/);
    assert.equal(r.state.repairFailures, 1);
    assert.equal(r.state.lastRefusal.kind, "preflight");
    assert.equal(r.state.lastRefusal.rejected, "session detail");
    assert.equal(r.state.strand, undefined);
  } finally {
    h.cleanup();
  }
});

test("#931 a refusal naming a path this session changed is its own: the failure counts and the queue continues", async () => {
  const h = fixture();
  try {
    const start = h.rev("main");
    h.stage("src/a.txt");
    const r = await land(h, { gates: { shapeGate: shapeNaming }, startTip: start });
    assert.deepEqual(r.next, { next: "continue" });
    assert.equal(r.summary.failed, 1);
    assert.equal(r.state.consecutiveFailures, 1);
    assert.equal(r.state.consecutiveRefusals, 1);
    assert.equal(r.state.repairFailures, 0);
    assert.deepEqual(r.state.strand, { ticket: 931, startTip: start });
    assert.match(r.state.refusalStopReason, /this session's commits cannot land/);
    assert.match(r.text, /touch the refused path\(s\): src\/a\.txt/);
  } finally {
    h.cleanup();
  }
});

test("#931 the third own refusal in a row stops the queue with the refusal reason", async () => {
  const h = fixture();
  try {
    const start = h.rev("main");
    h.stage("src/a.txt");
    const r = await land(h, { gates: { shapeGate: shapeNaming }, startTip: start, state: { consecutiveRefusals: 2, consecutiveFailures: 2 } });
    assert.equal(r.next.next, "stop");
    assert.equal(r.next.exitCode, 1);
    assert.match(r.next.stopReason, /this session's commits cannot land/);
  } finally {
    h.cleanup();
  }
});

test("#931 a refusal on a path the branch carried before the session is inherited: unlanded, no failure counted", async () => {
  const h = fixture();
  try {
    h.stage("src/a.txt");
    const r = await land(h, { gates: { shapeGate: shapeNaming }, startTip: h.rev(STAGING_BRANCH) });
    assert.deepEqual(r.next, { next: "unlanded" });
    assert.equal(r.summary.failed, 0);
    assert.equal(r.state.consecutiveFailures, 0);
    assert.match(r.text, /not this session's refusal/);
  } finally {
    h.cleanup();
  }
});

test("#931 a refusal that names no path cannot be attributed: the queue stops and keeps the strand", async () => {
  const h = fixture();
  try {
    h.stage("a.txt");
    const r = await land(h, { gates: { suiteGate: { ...green, testArgv: ["false"] } }, startTip: h.rev("main") });
    assert.equal(r.next.next, "stop");
    assert.match(r.next.stopReason, /cannot be attributed to this session/);
    assert.equal(r.summary.failed, 1);
    assert.equal(r.state.strand.ticket, 931);
  } finally {
    h.cleanup();
  }
});
