import { after } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSpawn } from "../spawn-one.mjs";
import { runRecordPath } from "../src/run-record.mjs";
import { FIXED_NOW, fakeProviderFactory, initTempRepo, makeFakeHandle, sink, testCreateSandboxImpl } from "./spawn-one-fixture.mjs";

let fullRunCache;
export async function fullRun() {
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

let baseRunCache;
export async function fullRunWithBaseAndAttachments() {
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
