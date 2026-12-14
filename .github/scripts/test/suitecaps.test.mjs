import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";
import { capVerdict, capWrap, diskVerdict, memoryNote, startDiskCap, dirSizeMb } from "../suite-caps.mjs";

const MEM_CAP = process.platform !== "linux" && "needs the linux ulimit -v heap cap — RLIMIT_AS is not enforced here, so the blowup would never trip the cap";

const runWrapped = (script, env, platform = "linux") => {
  const dir = mkdtempSync(join(tmpdir(), "suitecaps-"));
  const file = join(dir, "f.test.mjs");
  writeFileSync(file, script);
  const { argv } = capWrap([process.execPath, "--test", "--test-reporter=tap", file], env, platform);
  const clean = { ...process.env };
  delete clean.NODE_TEST_CONTEXT;
  delete clean.NODE_OPTIONS;
  const r = spawnSync(argv[0], argv.slice(1), { encoding: "utf8", timeout: spawnBackstopMs(), env: clean });
  rmSync(dir, { recursive: true, force: true });
  return { r, output: r.stdout + r.stderr };
};

test("a CPU busy loop is killed by SIGXCPU and the verdict names SUITE_CPU_CAP_SECS", () => {
  const env = { SUITE_CPU_CAP_SECS: "1" };
  const { r, output } = runWrapped("while(true){}", env);
  assert.notEqual(r.status, 0);
  assert.match(output, /SIGXCPU/);
  assert.match(capVerdict({ output, env }), /CPU CAP.*SUITE_CPU_CAP_SECS=1s/);
});

test("a heap blowup under SUITE_MEM_CAP_MB is named as the memory cap", { skip: MEM_CAP }, () => {
  const env = { SUITE_MEM_CAP_MB: "2048" };
  const { r, output } = runWrapped("const a=[];while(true)a.push(new ArrayBuffer(1<<26));", env);
  assert.notEqual(r.status, 0);
  assert.match(capVerdict({ output, env }) ?? "", /MEMORY CAP.*SUITE_MEM_CAP_MB=2048/);
});

test("macOS gets one memory-cap-unavailable line and no ulimit -v", () => {
  const { argv, notes } = capWrap(["node"], { SUITE_MEM_CAP_MB: "2048" }, "darwin");
  assert.equal(notes.length, 1);
  assert.match(notes[0], /memory cap unavailable on darwin/);
  assert.doesNotMatch(argv[2], /ulimit -v/);
  assert.equal(memoryNote({}, "linux"), null);
  assert.equal(capVerdict({ output: "signal: 'SIGKILL'", platform: "darwin" }), null);
});

test("the disk cap fires once suite tmp passes SUITE_TMP_CEILING_MB, naming it", async () => {
  const env = { SUITE_TMP_CEILING_MB: "1" };
  assert.equal(diskVerdict(0.5, env), null);
  assert.match(diskVerdict(2, env), /DISK CAP.*SUITE_TMP_CEILING_MB=1/);
  const dir = mkdtempSync(join(tmpdir(), "suitecaps-disk-"));
  writeFileSync(join(dir, "big"), Buffer.alloc(3 * 1024 * 1024, 1));
  assert.ok(dirSizeMb(dir) >= 3);
  const hit = await new Promise((resolve) => {
    const keepAlive = setInterval(() => {}, 1000);
    startDiskCap({ dir, env, intervalSecs: 0.05, onBreach: (line) => {
      clearInterval(keepAlive);
      resolve(line);
    } });
  });
  rmSync(dir, { recursive: true, force: true });
  assert.match(hit, /DISK CAP/);
});
