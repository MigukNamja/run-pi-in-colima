import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/spawn-main.mjs";
import { initTempRepo, makeFakeHandle, sink, testCreateSandboxImpl } from "./spawn-one-fixture.mjs";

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
