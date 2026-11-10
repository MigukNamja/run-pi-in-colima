import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "@ai-hero/sandcastle";
import {
  DEFAULT_IMAGE,
  DEFAULT_MODEL,
  SpawnArgsError,
  branchExistsInRepo,
  captureSessionFile,
  extractSessionId,
  main,
  makeProviderFactory,
  parseSpawnArgs,
  piPrintCommand,
  resolveBaseBranch,
  runSpawn,
} from "../spawn-one.mjs";
import { ATTACHMENTS_DIR_NAME, attachmentsPreamble, stageAttachments } from "../src/attachments.mjs";
import { branchForRun, createRunRecord, readRunRecord, runRecordPath, transitionRunRecord, writeRunRecord } from "../src/run-record.mjs";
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
    set text(value) {
      text = value;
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

test("a full run's base defaults to the checked-out branch and its resolved sha", async () => {
  const { record, repo } = await fullRun();
  const mainSha = execFileSync("git", ["-C", repo, "rev-parse", "--verify", "refs/heads/main"]).toString().trim();
  assert.equal(record.baseBranch, "main");
  assert.equal(record.baseCommit, mainSha);
  assert.deepEqual(record.attachments, []);
});

test("the worktree is forked from the recorded base commit", async () => {
  const { record, repo } = await fullRun();
  const worktreeHead = execFileSync("git", ["-C", record.worktree, "rev-parse", "HEAD"]).toString().trim();
  assert.equal(worktreeHead, record.baseCommit);
  assert.equal(worktreeHead, execFileSync("git", ["-C", repo, "rev-parse", "refs/heads/main"]).toString().trim());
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

function fakeRunDocker(log) {
  return async (args) => {
    log.push(args);
    if (args[0] === "ps") return "";
    if (args[0] === "image") return "";
    return "abc123deadbeef";
  };
}

function volumeFlagsOf(runArgs) {
  return runArgs.flatMap((a, i) => (a === "-v" ? [runArgs[i + 1]] : []));
}

test("the attachment mount reaches the launch argv read-only, never the parent .runs", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-mounts-"));
  const runId = "20261109-193000-aa11";
  const staged = stageAttachments(runsDir, runId, [join(repo, "seed.txt")]);
  const dockerLog = [];
  try {
    const factory = makeProviderFactory({
      imageName: "test-image",
      mounts: [{ hostPath: join(repo, "seed.txt"), sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true }],
      attachmentsDirFor: (id) => join(runsDir, id, ATTACHMENTS_DIR_NAME),
      proxy: null,
      deps: { runDocker: fakeRunDocker(dockerLog) },
    });
    const identity = await factory({ runId, task: "t", createdAt: "c", env: {} });
    await identity.provider.create({
      worktreePath: join(repo, "wt"),
      hostRepoPath: repo,
      mounts: [{ hostPath: join(repo, "wt"), sandboxPath: "/home/agent/workspace" }],
      env: {},
    });
    const runArgs = dockerLog.find((args) => args[0] === "run");
    const volumes = volumeFlagsOf(runArgs);
    const attachmentVolume = volumes.find((v) => v.endsWith(":/home/agent/attachments:ro,z"));
    assert.ok(attachmentVolume, "the attachments dir must be mounted read-only at /home/agent/attachments");
    assert.equal(attachmentVolume.split(":")[0], join(runsDir, runId, ATTACHMENTS_DIR_NAME));
    assert.equal(
      volumes.some((v) => v.startsWith(runsDir + ":") || v.includes(`.runs:`)),
      false,
      "the parent .runs dir must never be mounted — a sibling run's folder must stay invisible",
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("no attachments means no attachment mount and no preamble", async () => {
  const dockerLog = [];
  const factory = makeProviderFactory({ imageName: "test-image", mounts: [], attachmentsDirFor: () => "/definitely-missing-dir", proxy: null, deps: { runDocker: fakeRunDocker(dockerLog) } });
  const identity = await factory({ runId: "nomount", task: "t", createdAt: "c", env: {} });
  await identity.provider.create({
    worktreePath: "/repo/wt",
    hostRepoPath: "/repo",
    mounts: [{ hostPath: "/repo/wt", sandboxPath: "/home/agent/workspace" }],
    env: {},
  });
  const volumes = volumeFlagsOf(dockerLog.find((args) => args[0] === "run"));
  assert.equal(volumes.some((v) => v.includes("/home/agent/attachments")), false);
  assert.equal(attachmentsPreamble([]), "");
});

let baseRunCache;
async function fullRunWithBaseAndAttachments() {
  if (baseRunCache) return baseRunCache;
  const repo = initTempRepo();
  execFileSync("git", ["-C", repo, "branch", "feature/bug123"]);
  writeFileSync(join(repo, "notes for the run.txt"), "attach me\n");
  writeFileSync(join(repo, "café.png"), "png-bytes\n");
  execFileSync("git", ["-C", repo, "add", "."]);
  execFileSync("git", ["-C", repo, "commit", "-qm", "attachment sources"]);
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-base-"));
  const runId = "20261109-181530-be99";
  const observed = {};
  const handle = makeFakeHandle({
    onExec: (command, opts) => {
      observed.stdin = opts.stdin;
      observed.command = command;
    },
  });
  const out = sink();
  const { record, failure } = await runSpawn({
    task: "use the pictures",
    runsDir,
    repoRoot: repo,
    model: "test/model",
    runId,
    base: "main",
    attachments: [join(repo, "notes for the run.txt"), join(repo, "café.png")],
    close: true,
    providerFactory: fakeProviderFactory(handle, []),
    createSandboxImpl: testCreateSandboxImpl(handle),
    now: FIXED_NOW,
    out,
  });
  baseRunCache = { repo, runsDir, runId, record, failure, observed };
  return baseRunCache;
}

after(() => {
  if (!baseRunCache) return;
  rmSync(baseRunCache.repo, { recursive: true, force: true });
  rmSync(baseRunCache.runsDir, { recursive: true, force: true });
});

test("--base main forks the run branch from main and records both base fields", async () => {
  const { record, failure, repo } = await fullRunWithBaseAndAttachments();
  assert.equal(failure, null);
  const mainSha = execFileSync("git", ["-C", repo, "rev-parse", "--verify", "refs/heads/main"]).toString().trim();
  assert.equal(record.baseBranch, "main");
  assert.equal(record.baseCommit, mainSha);
  const worktreeHead = execFileSync("git", ["-C", record.worktree, "rev-parse", "HEAD"]).toString().trim();
  assert.equal(worktreeHead, mainSha, "the worktree must be forked from main's sha");
  const checkedOut = execFileSync("git", ["-C", record.worktree, "rev-parse", "--abbrev-ref", "HEAD"]).toString().trim();
  assert.equal(checkedOut, record.branch);
});

test("--attachment stages bytes into the run folder and lists them on the record", async () => {
  const { record, runsDir, runId } = await fullRunWithBaseAndAttachments();
  const dir = join(runsDir, runId, "attachments");
  assert.deepEqual(record.attachments, [
    { name: "notes for the run.txt", bytes: "attach me\n".length, mediaType: "text/plain" },
    { name: "café.png", bytes: "png-bytes\n".length, mediaType: "image/png" },
  ]);
  assert.equal(readFileSync(join(dir, "notes for the run.txt"), "utf8"), "attach me\n");
  assert.equal(readFileSync(join(dir, "café.png"), "utf8"), "png-bytes\n");
  assert.equal(statSync(join(dir, "café.png")).isFile(), true, "staged bytes are regular files");
  assert.equal(existsSync(join(dir, "notes for the run.txt")), true);
});

test("the attachment preamble names the in-sandbox paths ahead of the task", async () => {
  const { observed } = await fullRunWithBaseAndAttachments();
  assert.ok(observed.stdin.startsWith("The files attached to this task are mounted read-only at /home/agent/attachments:\n"));
  assert.ok(observed.stdin.includes("- /home/agent/attachments/notes for the run.txt\n"));
  assert.ok(observed.stdin.includes("- /home/agent/attachments/café.png\n"));
  assert.ok(observed.stdin.endsWith("use the pictures"), "the task follows the preamble verbatim");
});

test("a --base that does not exist refuses, naming the branch, with no run folder", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-nobase-"));
  try {
    await assert.rejects(
      () =>
        runSpawn({
          task: "t",
          runsDir,
          repoRoot: repo,
          model: "test/model",
          runId: "20261109-193100-cc01",
          base: "does-not-exist",
          providerFactory: fakeProviderFactory(makeFakeHandle(), []),
          createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()),
          now: FIXED_NOW,
          out: sink(),
        }),
      /base branch 'does-not-exist' does not exist/,
    );
    assert.deepEqual(readdirSync(runsDir), [], "no run folder may be created for a refused base");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("a run branch that already exists in the repo refuses to claim it", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-claimrepo-"));
  const runId = "already-in-repo";
  execFileSync("git", ["-C", repo, "branch", branchForRun(runId)]);
  try {
    await assert.rejects(
      () =>
        runSpawn({
          task: "t",
          runsDir,
          repoRoot: repo,
          model: "test/model",
          runId,
          providerFactory: fakeProviderFactory(makeFakeHandle(), []),
          createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()),
          now: FIXED_NOW,
          out: sink(),
        }),
      /branch 'vito\/already-in-repo' already exists in the repo/,
    );
    assert.deepEqual(readdirSync(runsDir), [], "no run folder may be created for a refused branch");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("a missing attachment source refuses with no run folder", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-miss-"));
  try {
    await assert.rejects(
      () =>
        runSpawn({
          task: "t",
          runsDir,
          repoRoot: repo,
          model: "test/model",
          runId: "20261109-193200-dd01",
          attachments: ["/definitely/missing/source.png"],
          providerFactory: fakeProviderFactory(makeFakeHandle(), []),
          createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()),
          now: FIXED_NOW,
          out: sink(),
        }),
      /attachment source '\/definitely\/missing\/source.png' is missing or unreadable/,
    );
    assert.deepEqual(readdirSync(runsDir), [], "no run folder may be created for a refused attachment");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("resolveBaseBranch: explicit base, detached HEAD, and the refusal", async () => {
  const repo = initTempRepo();
  const mainSha = execFileSync("git", ["-C", repo, "rev-parse", "refs/heads/main"]).toString().trim();
  assert.deepEqual(await resolveBaseBranch(repo, "main"), { baseBranch: "main", baseCommit: mainSha });
  assert.deepEqual(await resolveBaseBranch(repo, mainSha), { baseBranch: mainSha, baseCommit: mainSha });
  await assert.rejects(() => resolveBaseBranch(repo, "does-not-exist"), /base branch 'does-not-exist' does not exist/);
  assert.deepEqual(await resolveBaseBranch(repo, undefined), { baseBranch: "main", baseCommit: mainSha });
  execFileSync("git", ["-C", repo, "checkout", "--quiet", "--detach", "main"]);
  assert.deepEqual(await resolveBaseBranch(repo, undefined), { baseBranch: null, baseCommit: mainSha });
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
    base: undefined,
    attachments: [],
  });
  assert.deepEqual(
    parseSpawnArgs(["task text", "--close", "--model", "m1", "--image", "i1", "--base", "main", "--attachment", "a.png", "--attachment", "b c.pdf", "--no-proxy"], { model: "d", image: "e" }),
    {
      task: "task text",
      close: true,
      model: "m1",
      image: "i1",
      useProxy: false,
      runId: undefined,
      base: "main",
      attachments: ["a.png", "b c.pdf"],
    },
  );
  assert.throws(() => parseSpawnArgs([]), SpawnArgsError);
  assert.throws(() => parseSpawnArgs(["--close"]), SpawnArgsError);
  assert.throws(() => parseSpawnArgs(["task", "--bogus"]), /unknown flag '--bogus'/);
  assert.throws(() => parseSpawnArgs(["task", "--model"]), /--model needs a value/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id"]), /--run-id needs a value/);
  assert.throws(() => parseSpawnArgs(["task", "--base"]), /--base needs a value/);
  assert.throws(() => parseSpawnArgs(["task", "--attachment"]), /--attachment needs a value/);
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

test("the CLI accepts --base and repeatable --attachment and lands the record", async () => {
  const repo = initTempRepo();
  mkdirSync(join(repo, ".sandcastle"));
  writeFileSync(join(repo, ".sandcastle", "models.json"), "{}\n");
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cli-"));
  const note = join(repo, "note one.md");
  writeFileSync(note, "note bytes\n");
  const pic = join(repo, "shot.png");
  writeFileSync(pic, "png\n");
  const handle = makeFakeHandle();
  const out = sink();
  const err = sink();
  const code = await main(
    ["cli task", "--base", "main", "--attachment", note, "--attachment", pic, "--no-proxy"],
    {
      repoRoot: repo,
      runsDir,
      out,
      err,
      createSandboxImpl: testCreateSandboxImpl(handle),
      now: () => new Date("2026-11-09T20:00:00.000Z"),
    },
  );
  try {
    assert.equal(code, 0, `expected exit 0, got ${code}: ${err.text}`);
    const recordPath = out.text.match(/record: (.*)\/record\.json/)?.[1];
    assert.ok(recordPath, `the record line must name the record file: ${out.text.slice(0, 200)}`);
    const record = JSON.parse(readFileSync(join(recordPath, "record.json"), "utf8"));
    const mainSha = execFileSync("git", ["-C", repo, "rev-parse", "refs/heads/main"]).toString().trim();
    assert.equal(record.baseBranch, "main");
    assert.equal(record.baseCommit, mainSha);
    assert.deepEqual(record.attachments, [
      { name: "note one.md", bytes: "note bytes\n".length, mediaType: "text/markdown" },
      { name: "shot.png", bytes: 4, mediaType: "image/png" },
    ]);
    assert.equal(existsSync(join(runsDir, record.id, "attachments", "note one.md")), true);
    const worktreeHead = execFileSync("git", ["-C", record.worktree, "rev-parse", "HEAD"]).toString().trim();
    assert.equal(worktreeHead, mainSha);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("the CLI refuses a bad base or attachment with a clean error and exit 1", async () => {
  const repo = initTempRepo();
  mkdirSync(join(repo, ".sandcastle"));
  writeFileSync(join(repo, ".sandcastle", "models.json"), "{}\n");
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cli-refuse-"));
  const out = sink();
  const err = sink();
  const deps = { repoRoot: repo, runsDir, out, err, createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()) };
  try {
    const badBase = await main(["task", "--base", "nope", "--no-proxy"], deps);
    assert.equal(badBase, 1);
    assert.match(err.text, /base branch 'nope' does not exist/);
    assert.deepEqual(readdirSync(runsDir), []);
    err.text = "";
    const badAttachment = await main(["task", "--attachment", "/gone.png", "--no-proxy"], deps);
    assert.equal(badAttachment, 1);
    assert.match(err.text, /'\/gone.png' is missing or unreadable/);
    assert.deepEqual(readdirSync(runsDir), []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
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
