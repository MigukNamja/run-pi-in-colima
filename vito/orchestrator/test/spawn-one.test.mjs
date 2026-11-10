import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "@ai-hero/sandcastle";
import {
  DEFAULT_IMAGE,
  DEFAULT_MODEL,
  SpawnArgsError,
  captureSessionFile,
  extractSessionId,
  main,
  parseSpawnArgs,
  piPrintCommand,
  runSpawn,
} from "../spawn-one.mjs";
import { createRunRecord, readRunRecord, runRecordPath, transitionRunRecord, writeRunRecord } from "../src/run-record.mjs";
import { readEvents } from "../src/events.mjs";
import { DEFAULT_MODEL as SHARED_DEFAULT_MODEL } from "../src/default-model.mjs";

const PI_LINES = [
  `{"type":"session","id":"test-session","version":"0.1.0"}`,
  `{"type":"agent_start","model":"test/model"}`,
];

function initTempRepo() {
  const repo = mkdtempSync(join(tmpdir(), "vito-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.invalid"]);
  execFileSync("git", ["-C", repo, "config", "user.name", "test"]);
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  execFileSync("git", ["-C", repo, "add", "seed.txt"]);
  execFileSync("git", ["-C", repo, "commit", "-qm", "seed"]);
  return repo;
}

function makeFakeHandle({ piLines = PI_LINES, exitCode = 0, writeSession = true, onExec } = {}) {
  const calls = [];
  return {
    calls,
    exec: async (command, opts = {}) => {
      calls.push({ command, opts });
      if (onExec) onExec(command, opts);
      if (writeSession) {
        const dir = join(opts.cwd, ".sandcastle", "pi-sessions");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "20260101-000000_test-session.jsonl"), piLines.join("\n") + "\n");
      }
      for (const line of piLines) opts.onLine?.(line);
      return { stdout: piLines.join("\n") + "\n", stderr: "pi stderr noise\n", exitCode };
    },
    close: async () => {
      calls.push({ close: true });
    },
  };
}

function fakeProviderFactory(handle, stops) {
  return async (input) => {
    return {
      provider: {
        tag: "bind-mount",
        name: "fake",
        env: {},
        create: async () => handle,
      },
      containerName: `vito-${input.runId}`,
      labels: input,
      stop: async () => stops.push(input.runId),
    };
  };
}

function testCreateSandboxImpl(handle) {
  return (options) =>
    createSandbox({
      ...options,
      _test: { buildSandbox: () => ({ exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }) }), bindMountHandle: handle },
    });
}

function sink() {
  let text = "";
  return {
    get text() {
      return text;
    },
    write(s) {
      text += s;
    },
  };
}

const FIXED_NOW = () => new Date("2026-11-08T18:15:30Z");

let fullRunCache;
async function fullRun() {
  if (fullRunCache) return fullRunCache;
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-"));
  const runId = "20261108-181530-ab12";
  const observed = {};
  const handle = makeFakeHandle({
    onExec: (command, opts) => {
      observed.recordAtExec = JSON.parse(readFileSync(runRecordPath(runsDir, runId), "utf8"));
      observed.stdin = opts.stdin;
      observed.command = command;
    },
  });
  const stops = [];
  const out = sink();
  const { record, failure } = await runSpawn({
    task: "check the pumps",
    runsDir,
    repoRoot: repo,
    model: "test/model",
    runId,
    close: true,
    providerFactory: fakeProviderFactory(handle, stops),
    createSandboxImpl: testCreateSandboxImpl(handle),
    now: FIXED_NOW,
    out,
  });
  fullRunCache = { repo, runsDir, runId, record, failure, observed, handle, stops, out };
  return fullRunCache;
}

after(() => {
  if (!fullRunCache) return;
  rmSync(fullRunCache.repo, { recursive: true, force: true });
  rmSync(fullRunCache.runsDir, { recursive: true, force: true });
});

test("a full run settles the record done with the run's identity and container", async () => {
  const { record, failure, runId } = await fullRun();
  assert.equal(failure, null);
  assert.equal(record.id, runId);
  assert.equal(record.status, "done");
  assert.equal(record.task, "check the pumps");
  assert.equal(record.branch, `vito/${runId}`);
  assert.equal(record.container.name, `vito-${runId}`);
  assert.deepEqual(record.container.labels, {
    "vito.run-id": runId,
    "vito.task": "check the pumps",
    "vito.created-at": "2026-11-08T18:15:30.000Z",
  });
});

test("a full run records pi's exit: code, reason, session id and the terminal timestamps", async () => {
  const { record } = await fullRun();
  assert.equal(record.exitCode, 0);
  assert.equal(record.exitReason, "pi exited 0");
  assert.equal(record.sessionId, "test-session");
  assert.equal(record.startedAt, "2026-11-08T18:15:30.000Z");
  assert.ok(record.closedAt);
});

test("a full run: the record is running with its worktree and container before the agent starts", async () => {
  const { observed, runId } = await fullRun();
  assert.equal(observed.recordAtExec.status, "running");
  assert.equal(observed.recordAtExec.container.name, `vito-${runId}`);
  assert.ok(observed.recordAtExec.worktree, "worktree must be on the record before the agent starts");
});

test("a full run feeds the task to pi on stdin with the pinned command", async () => {
  const { observed } = await fullRun();
  assert.equal(observed.stdin, "check the pumps");
  assert.match(observed.command, /^pi -p --mode json --model 'test\/model'$/);
});

test("a full run appends every pi line to the event log in order", async () => {
  const { runsDir, runId } = await fullRun();
  const events = readEvents(join(runsDir, runId, "events.ndjson"));
  assert.deepEqual(
    events.map((e) => e.seq),
    [1, 2],
  );
  assert.equal(JSON.parse(events[0].line).type, "session");
  assert.equal(events[1].line, PI_LINES[1]);
});

test("a full run captures the newest pi session file next to the record", async () => {
  const { record, runsDir, runId } = await fullRun();
  assert.equal(record.session, join(runsDir, runId, "session.jsonl"));
  assert.equal(readFileSync(record.session, "utf8"), PI_LINES.join("\n") + "\n");
});

test("a full run with --close preserves the worktree on the claimed branch and keeps the container", async () => {
  const { record, handle, stops } = await fullRun();
  assert.match(record.worktree, /\.sandcastle[\/\\]worktrees[\/\\]vito-20261108-181530-ab12$/);
  assert.ok(existsSync(record.worktree), "close preserves the worktree when pi left session files");
  assert.ok(handle.calls.some((c) => c.close), "provider close must run before worktree disposition");
  assert.deepEqual(stops, [], "close: true means keep the container, so stop is not called");
  const checkedOut = execFileSync("git", ["-C", record.worktree, "rev-parse", "--abbrev-ref", "HEAD"]).toString().trim();
  assert.equal(checkedOut, record.branch);
});

test("a full run prints the record path and the final status, leaving no tmp residue", async () => {
  const { out, runsDir, runId } = await fullRun();
  assert.ok(out.text.includes(`record: ${runRecordPath(runsDir, runId)}`));
  assert.ok(out.text.includes('"status": "done"'));
  assert.ok(existsSync(runRecordPath(runsDir, runId)));
  assert.equal(existsSync(`${runRecordPath(runsDir, runId)}.tmp`), false);
});

test("a nonzero pi exit lands the record in failed with the exit code kept", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-"));
  const runId = "20261109-090000-cd34";
  const handle = makeFakeHandle({ exitCode: 1, writeSession: false });
  const stops = [];
  const { record, failure } = await runSpawn({
    task: "break on purpose",
    runsDir,
    repoRoot: repo,
    model: "test/model",
    runId,
    providerFactory: fakeProviderFactory(handle, stops),
    createSandboxImpl: testCreateSandboxImpl(handle),
    now: FIXED_NOW,
    out: sink(),
  });
  assert.equal(failure, null);
  assert.equal(record.status, "failed");
  assert.equal(record.exitCode, 1);
  assert.equal(record.exitReason, "pi exited 1");
  assert.ok(record.closedAt);
  const onDisk = readRunRecord(runsDir, runId);
  assert.equal(onDisk.status, "failed");
  assert.equal(onDisk.exitCode, 1);
  assert.deepEqual(stops, [runId]);
  const events = readEvents(join(runsDir, runId, "events.ndjson"));
  assert.equal(events.length, 2, "lines emitted before the failure are kept");
});

test("an orchestration failure still closes the record as failed with the reason", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-"));
  const runId = "20261109-090001-ef56";
  const handle = makeFakeHandle();
  const stops = [];
  const { record, failure } = await runSpawn({
    task: "t",
    runsDir,
    repoRoot: repo,
    model: "test/model",
    runId,
    providerFactory: fakeProviderFactory(handle, stops),
    createSandboxImpl: async () => {
      throw new Error("worktree add exploded");
    },
    now: FIXED_NOW,
    out: sink(),
  });
  assert.match(String(failure), /worktree add exploded/);
  assert.equal(record.status, "failed");
  assert.match(record.exitReason, /worktree add exploded/);
  assert.equal(record.container.name, `vito-${runId}`);
  assert.deepEqual(stops, [], "no provider.create ran, so no container to stop");
  assert.equal(record.worktree, null);
  assert.equal(readRunRecord(runsDir, runId).status, "failed");
});

test("a second spawn on the same branch refuses and leaves the first record untouched", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-"));
  const runId = "collide";
  const existing = transitionRunRecord(createRunRecord({ runId, task: "original task", createdAt: "2026-11-08T00:00:00.000Z" }), "running");
  writeRunRecord(runsDir, existing);
  const handle = makeFakeHandle();
  const stops = [];
  await assert.rejects(
    () =>
      runSpawn({
        task: "clobber attempt",
        runsDir,
        repoRoot: repo,
        model: "test/model",
        runId,
        providerFactory: fakeProviderFactory(handle, stops),
        createSandboxImpl: testCreateSandboxImpl(handle),
        now: FIXED_NOW,
        out: sink(),
      }),
    /branch 'vito\/collide' is already claimed by run 'collide'/,
  );
  assert.equal(handle.calls.length, 0);
  assert.deepEqual(stops, []);
  const untouched = readRunRecord(runsDir, runId);
  assert.equal(untouched.task, "original task");
  assert.equal(untouched.status, "running");
  assert.equal(existsSync(join(runsDir, runId, "events.ndjson")), false);
});

test("parseSpawnArgs handles the documented surface and refuses the rest", () => {
  assert.deepEqual(parseSpawnArgs(["do", "the", "thing"]), {
    task: "do the thing",
    close: false,
    model: undefined,
    image: undefined,
    useProxy: true,
    runId: undefined,
  });
  assert.deepEqual(parseSpawnArgs(["task text", "--close", "--model", "m1", "--image", "i1", "--no-proxy"], { model: "d", image: "e" }), {
    task: "task text",
    close: true,
    model: "m1",
    image: "i1",
    useProxy: false,
    runId: undefined,
  });
  assert.throws(() => parseSpawnArgs([]), SpawnArgsError);
  assert.throws(() => parseSpawnArgs(["--close"]), SpawnArgsError);
  assert.throws(() => parseSpawnArgs(["task", "--bogus"]), /unknown flag '--bogus'/);
  assert.throws(() => parseSpawnArgs(["task", "--model"]), /--model needs a value/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id"]), /--run-id needs a value/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id", "../escape"]), /not container-name safe/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id", "-lead"]), /not container-name safe/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id", "has space"]), /not container-name safe/);
  assert.equal(parseSpawnArgs(["task", "--run-id", "v1_2.3-x"]).runId, "v1_2.3-x");
});

test("pi command quoting and session-id extraction", () => {
  assert.equal(DEFAULT_MODEL, SHARED_DEFAULT_MODEL, "spawn-one re-exports the shared default — one hand-maintained model value in the tree (vito/orchestrator/src/default-model.mjs)");
  assert.ok(SHARED_DEFAULT_MODEL.includes("/"), "the default is a bare provider/model id — pi's own reasoning-effort default applies (#518)");
  assert.equal(piPrintCommand("greenpt/glm-5.3-flash:medium"), `pi -p --mode json --model 'greenpt/glm-5.3-flash:medium'`);
  assert.equal(piPrintCommand(`evil'$(rm -rf /)`), `pi -p --mode json --model 'evil'\\''$(rm -rf /)'`);
  assert.equal(extractSessionId(PI_LINES[0]), "test-session");
  assert.equal(extractSessionId(PI_LINES[1]), null);
  assert.equal(extractSessionId("not json"), null);
  assert.equal(extractSessionId(`{"type":"session","id":42}`), null);
  assert.equal(extractSessionId(`{"type":"session"}`), null);
});

test("captureSessionFile picks the newest pi session jsonl or nothing", () => {
  const worktree = mkdtempSync(join(tmpdir(), "vito-wt-"));
  assert.equal(captureSessionFile(worktree, "/dev/null-target-x"), null);
  const dir = join(worktree, ".sandcastle", "pi-sessions");
  mkdirSync(dir, { recursive: true });
  assert.equal(captureSessionFile(worktree, join(worktree, "out.jsonl")), null);
  writeFileSync(join(dir, "older.jsonl"), "old\n");
  writeFileSync(join(dir, "newer.jsonl"), "new\n");
  writeFileSync(join(dir, "ignore.txt"), "x\n");
  const target = join(worktree, "captured.jsonl");
  const captured = captureSessionFile(worktree, target);
  assert.equal(captured, target);
  assert.equal(readFileSync(target, "utf8"), "new\n");
});

test("the CLI refuses to run without a task, printing usage and exit code 2", () => {
  const cwd = join(import.meta.dirname, "..");
  let status = 0;
  try {
    execFileSync("node", ["spawn-one.mjs"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    status = e.status;
    assert.match(e.stderr, /usage: node spawn-one\.mjs/);
  }
  assert.equal(status, 2);
  let status2 = 0;
  try {
    execFileSync("node", ["spawn-one.mjs", "--wat"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    status2 = e.status;
    assert.match(e.stderr, /unknown flag '--wat'/);
  }
  assert.equal(status2, 2);
});
