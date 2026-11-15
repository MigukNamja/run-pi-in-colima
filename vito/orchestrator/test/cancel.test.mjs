import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  dropSignalHandlersAddedSince,
  installCancelHandlers,
  makeAbort,
  requestAbort,
  signalListenerSnapshot,
} from "../src/spawn-cancel.mjs";
import { parseSpawnArgs, runSpawn } from "../spawn-one.mjs";
import { cancelIfLive, createRunRecord, readRunRecord, runRecordPath } from "../src/run-record.mjs";
import { readEvents } from "../src/events.mjs";

const PI_LINES = [
  `{"type":"session","id":"cancel-session"}`,
  `{"type":"agent_start","model":"test/model"}`,
  `{"type":"message_update","text":"partial"}`,
];

function initTempRepo() {
  const repo = mkdtempSync(join(tmpdir(), "vito-cancel-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.invalid"]);
  execFileSync("git", ["-C", repo, "config", "user.name", "test"]);
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  execFileSync("git", ["-C", repo, "add", "seed.txt"]);
  execFileSync("git", ["-C", repo, "commit", "-qm", "seed"]);
  return repo;
}

function sink() {
  let text = "";
  return { write: (s) => (text += s), get text() { return text; } };
}

function deferred() {
  let resolveIt;
  const promise = new Promise((resolve) => { resolveIt = resolve; });
  return { promise, resolve: resolveIt };
}

function waitingHandle({ gate } = {}) {
  const calls = { exec: 0, stop: 0 };
  const handle = {
    calls,
    exec: async (command, opts = {}) => {
      calls.exec += 1;
      const dir = join(opts.cwd, ".sandcastle", "pi-sessions");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "20260101-000000_cancel-session.jsonl"), PI_LINES.join("\n") + "\n");
      for (const line of PI_LINES) opts.onLine?.(line);
      if (gate) await gate.promise;
      return { stdout: "done\n", stderr: "", exitCode: 0 };
    },
    close: async () => {},
  };
  const factory = async (input) => ({
    provider: { tag: "bind-mount", name: "fake", env: {}, create: async () => handle },
    containerName: `vito-${input.runId}`,
    labels: input,
    stop: async () => { calls.stop += 1; },
  });
  return { handle, factory, calls };
}

function testCreateSandboxImpl(handle) {
  return (options) =>
    createSandboxForTest(options, handle);
}

function createSandboxForTest(options, handle) {
  return {
    worktreePath: options.cwd,
    branch: options.branch,
    exec: (command, opts) => handle.exec(command, { ...opts, cwd: options.cwd }),
    close: handle.close,
  };
}

async function waitFor(predicate, what) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("parseSpawnArgs accepts a container-name safe --run-id and refuses the rest", () => {
  assert.equal(parseSpawnArgs(["task", "--run-id", "20261109-120000-ab12"]).runId, "20261109-120000-ab12");
  assert.equal(parseSpawnArgs(["task", "--run-id", "v1_2.3-x"]).runId, "v1_2.3-x");
  assert.throws(() => parseSpawnArgs(["task", "--run-id", "../escape"]), /not container-name safe/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id", "-lead"]), /not container-name safe/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id", ""]), /--run-id needs a value/);
});

test("requestAbort is idempotent and the handlers stop the sandbox once", () => {
  const abort = makeAbort();
  let stops = 0;
  abort.stopSandbox = () => { stops += 1; };
  const detach = installCancelHandlers(abort);
  process.emit("SIGTERM");
  assert.equal(abort.requested, true);
  assert.equal(stops, 1);
  process.emit("SIGINT");
  process.emit("SIGTERM");
  assert.equal(stops, 1);
  detach();
  process.emit("SIGTERM");
  assert.equal(stops, 1);
});

test("cancelIfLive closes live records and leaves terminal ones alone", () => {
  const base = { id: "r1", task: "t", createdAt: "2026-11-09T00:00:00Z" };
  const queued = createRunRecord({ runId: "r1", task: "t", createdAt: base.createdAt });
  const cancelled = cancelIfLive(queued, { exitReason: "cancelled" });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.exitReason, "cancelled");
  assert.ok(cancelled.closedAt);
  const done = { ...cancelled, status: "done", closedAt: "2026-11-09T01:00:00Z" };
  assert.equal(cancelIfLive(done), done);
});

test("a pre-cancelled spawn closes the record as cancelled without creating a container", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const { factory, calls } = waitingHandle();
  const abort = makeAbort();
  requestAbort(abort);
  const out = sink();
  const { record } = await runSpawn({
    task: "will not start",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: testCreateSandboxImpl({ exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }), close: async () => {} }),
    runId: "20261109-120000-ca01",
    abort,
    handleSignals: false,
    out,
  });
  assert.equal(record.status, "cancelled");
  assert.equal(record.exitReason, "cancelled");
  assert.ok(record.closedAt);
  assert.equal(calls.exec, 0);
  const stored = readRunRecord(runsDir, record.id);
  assert.equal(stored.status, "cancelled");
  assert.equal(readRunRecord(runsDir, record.id).branch, "vito/20261109-120000-ca01");
});

test("SIGTERM mid-run closes the record as cancelled, stops the container, keeps events", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const gate = deferred();
  const { factory, handle, calls } = waitingHandle({ gate });
  const runId = "20261109-120000-ca02";
  const out = sink();
  const runPromise = runSpawn({
    task: "long task",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: testCreateSandboxImpl(handle),
    runId,
    handleSignals: true,
    out,
  });
  const spawnDone = runPromise.then((r) => r.record);
  await waitFor(() => calls.exec === 1, "exec to start");
  process.emit("SIGTERM");
  gate.resolve();
  const record = await spawnDone;
  assert.equal(record.status, "cancelled");
  assert.equal(record.exitReason, "cancelled");
  assert.equal(record.sessionId, "cancel-session");
  assert.ok(record.closedAt);
  assert.ok(calls.stop >= 1);
  const stored = readRunRecord(runsDir, runId);
  assert.equal(stored.status, "cancelled");
  const events = readEvents(join(runsDir, runId, "events.ndjson"));
  assert.equal(events.length, PI_LINES.length);
  assert.equal(events[0].seq, 1);
});

test("a cancel racing a finished run loses cleanly and never rewrites done", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const { factory, handle } = waitingHandle();
  const runId = "20261109-120000-ca03";
  const abort = makeAbort();
  const out = sink();
  const runPromise = runSpawn({
    task: "quick task",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: testCreateSandboxImpl(handle),
    runId,
    abort,
    handleSignals: false,
    out,
  });
  await waitFor(() => {
    try {
      return readRunRecord(runsDir, "20261109-120000-ca03").status === "done";
    } catch {
      return false;
    }
  }, "the run to finish");
  requestAbort(abort);
  abort.stopSandbox?.();
  const { record } = await runPromise;
  assert.equal(record.status, "done");
  assert.equal(readRunRecord(runsDir, "20261109-120000-ca03").status, "done");
});

test("an orchestration failure after a cancel lands as cancelled, never failed", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const gate = deferred();
  const { factory, calls } = waitingHandle({ gate });
  const abort = makeAbort();
  const failingSandbox = async () => {
    await gate.promise;
    throw new Error("worktree exploded");
  };
  const out = sink();
  const runPromise = runSpawn({
    task: "task",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: failingSandbox,
    runId: "20261109-120000-ca04",
    abort,
    handleSignals: false,
    out,
  });
  await waitFor(() => {
    try {
      return readRunRecord(runsDir, "20261109-120000-ca04").status === "running";
    } catch {
      return false;
    }
  }, "running status");
  requestAbort(abort);
  gate.resolve();
  const { record, failure } = await runPromise;
  assert.ok(failure);
  assert.equal(record.status, "cancelled");
  assert.equal(readRunRecord(runsDir, "20261109-120000-ca04").status, "cancelled");
});

test("a cancel during an exec that never settles still closes the record cancelled and tears down", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const { factory, calls } = waitingHandle();
  const abort = makeAbort();
  const out = sink();
  const runId = "20261109-120000-ca05";
  const stuckSandbox = () => ({
    worktreePath: repo,
    branch: `vito/${runId}`,
    exec: () => new Promise(() => {}),
    close: async () => {},
  });
  const runPromise = runSpawn({
    task: "will hang in exec",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: stuckSandbox,
    runId,
    abort,
    handleSignals: false,
    out,
  });
  await waitFor(() => {
    try {
      return readRunRecord(runsDir, runId).status === "running";
    } catch {
      return false;
    }
  }, "running status");
  requestAbort(abort);
  const { record, failure } = await runPromise;
  assert.equal(failure, null);
  assert.equal(record.status, "cancelled");
  assert.equal(record.exitReason, "cancelled");
  assert.ok(record.closedAt);
  assert.equal(calls.stop, 1, "the container is still stopped after an exec that never settles");
  assert.equal(readRunRecord(runsDir, runId).status, "cancelled");
});

test("signal listeners added while the sandbox is built are dropped; earlier ones are kept", () => {
  const abort = makeAbort();
  const preexisting = () => {};
  const foreign = () => process.exit(1);
  process.on("SIGTERM", preexisting);
  const detach = installCancelHandlers(abort);
  try {
    const snapshot = signalListenerSnapshot();
    process.on("SIGTERM", foreign);
    process.on("SIGINT", foreign);
    assert.equal(dropSignalHandlersAddedSince(snapshot, abort), 2);
    assert.equal(process.listeners("SIGTERM").includes(foreign), false);
    assert.equal(process.listeners("SIGINT").includes(foreign), false);
    assert.equal(process.listeners("SIGTERM").includes(preexisting), true);
    assert.equal(process.listeners("SIGTERM").includes(abort.signalHandler), true);
  } finally {
    detach();
    process.removeListener("SIGTERM", preexisting);
    process.removeListener("SIGINT", foreign);
  }
  assert.equal(dropSignalHandlersAddedSince(signalListenerSnapshot(), makeAbort()), 0);
});

const CHILD_SCRIPT = `
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeAbort, runSpawn } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "spawn-one.mjs")).href)};

const [repo, runsDir, runId] = process.argv.slice(2);
const abort = makeAbort();
const providerFactory = async (input) => ({
  provider: { tag: "bind-mount", name: "fake", env: {}, create: async () => ({}) },
  containerName: "vito-" + input.runId,
  labels: input,
  stop: async () => {},
});
const createSandboxImpl = () => {
  process.on("SIGTERM", () => {
    console.log("vendored shutdown handler ran");
    process.exit(1);
  });
  return { worktreePath: repo, branch: "vito/" + runId, exec: () => new Promise(() => {}), close: async () => {} };
};
const status = () => {
  try {
    return JSON.parse(readFileSync(join(runsDir, runId, "record.json"), "utf8")).status;
  } catch {
    return null;
  }
};
const run = runSpawn({ task: "child task", runsDir, repoRoot: repo, providerFactory, createSandboxImpl, runId, abort });
const keepAlive = setInterval(() => {}, 250);
const ticker = setInterval(() => {
  if (status() !== "running") return;
  clearInterval(ticker);
  process.kill(process.pid, "SIGTERM");
}, 5);
const { record } = await run;
clearInterval(keepAlive);
console.log("record " + record.status + " " + record.exitReason);
`;

test("a cancel survives a sandbox that hard-exits on SIGTERM, in a real child process", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const runId = "20261109-120000-ca06";
  const scriptDir = mkdtempSync(join(tmpdir(), "vito-cancel-child-"));
  const script = join(scriptDir, "child.mjs");
  writeFileSync(script, CHILD_SCRIPT);
  const child = spawn(process.execPath, [script, repo, runsDir, runId], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const guard = setTimeout(() => child.kill("SIGKILL"), 10000);
  const code = await new Promise((resolveCode) => child.on("exit", (exitCode, signal) => resolveCode(exitCode ?? signal)));
  clearTimeout(guard);
  assert.equal(code, 0, `child exited ${code}:\n${output}`);
  assert.doesNotMatch(output, /vendored shutdown handler ran/);
  assert.match(output, /record cancelled cancelled/);
  const stored = readRunRecord(runsDir, runId);
  assert.equal(stored.status, "cancelled");
  assert.equal(stored.exitReason, "cancelled");
  assert.ok(stored.closedAt);
});

test("a cancel that lands while the sandbox is still being built closes the record first", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const runId = "20261109-120000-ca07";
  const { factory, calls } = waitingHandle();
  let statusSeenByVendorHandler = null;
  const sandboxUnderSignal = async () => {
    process.on("SIGTERM", () => {
      statusSeenByVendorHandler = readRunRecord(runsDir, runId).status;
    });
    process.emit("SIGTERM");
    return {
      worktreePath: repo,
      branch: `vito/${runId}`,
      exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      close: async () => {},
    };
  };
  const { record } = await runSpawn({
    task: "cancelled mid-build",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: sandboxUnderSignal,
    runId,
    handleSignals: true,
    out: sink(),
  });
  assert.equal(statusSeenByVendorHandler, "cancelled");
  assert.equal(record.status, "cancelled");
  assert.equal(record.exitReason, "cancelled");
  assert.ok(record.closedAt);
  assert.ok(calls.stop >= 1);
  assert.equal(readRunRecord(runsDir, runId).status, "cancelled");
});

test("the cancel handler closes the record, removes the container, then the proxy network", () => {
  const abort = makeAbort();
  const order = [];
  abort.onCancel = () => order.push("record");
  abort.stopSandbox = () => order.push("stop");
  abort.stopSandboxSync = () => order.push("rm-f");
  abort.stopProxy = () => order.push("proxy");
  const detach = installCancelHandlers(abort);
  try {
    process.emit("SIGTERM");
  } finally {
    detach();
  }
  assert.deepEqual(order, ["record", "stop", "rm-f", "proxy"]);
});
