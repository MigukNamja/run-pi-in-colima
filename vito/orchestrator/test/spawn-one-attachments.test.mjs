import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ATTACHMENTS_DIR_NAME, attachmentsPreamble, stageAttachments } from "../src/attachments.mjs";
import { makeProviderFactory } from "../src/spawn-cli.mjs";
import { runSpawn } from "../spawn-one.mjs";
import { FIXED_NOW, fakeProviderFactory, initTempRepo, makeFakeHandle, sink, testCreateSandboxImpl } from "./spawn-one-fixture.mjs";
import { fullRunWithBaseAndAttachments } from "./spawn-one-scenario.mjs";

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
