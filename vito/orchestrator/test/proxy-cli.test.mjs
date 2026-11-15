import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { main } from "../spawn-one.mjs";
import { startCredProxy } from "../src/proxy.mjs";
import { readRunRecord, runRecordPath } from "../src/run-record.mjs";
import { FIXED_NOW, cleanup, fakeDocker, makeFakeHandle, sink, startCapturedProxy, tempDir, testCreateSandboxImpl } from "./proxy-fixture.mjs";
import { initTempRepo, writeStore } from "./proxy-scenario.mjs";

test("a proxied spawn through the CLI: record.proxy filled, teardown owned by the spawn", async () => {
  const storeDir = tempDir("vito-proxy-store-");
  writeStore(storeDir);
  const repo = initTempRepo();
  const runsDir = tempDir("vito-proxy-runs-");
  const out = sink();
  const err = sink();
  let proxyHandle = null;
  try {
    const exitCode = await main(["write the log", "--close"], {
      repoRoot: repo,
      runsDir,
      out,
      err,
      storeDir,
      startProxy: async (opts) => {
        proxyHandle = await startCredProxy({ ...opts, docker: fakeDocker(), noSignalHandlers: true });
        return proxyHandle;
      },
      createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()),
      now: FIXED_NOW,
    });
    assert.equal(exitCode, 0);
    assert.equal(err.text, "", "a clean run prints nothing on stderr");

    const runId = readdirSync(runsDir)[0];
    const record = readRunRecord(runsDir, runId);
    assert.equal(record.status, "done");
    assert.deepEqual(record.proxy, { runId: proxyHandle.runId, network: proxyHandle.network, container: proxyHandle.container });
    assert.match(record.proxy.network, /^rpi-proxy-/);
    assert.ok(out.text.includes('"proxy"'), "the printed record carries the proxy summary");
    assert.ok(!existsSync(`${runRecordPath(runsDir, runId)}.tmp`));
  } finally {
    cleanup([storeDir, repo, runsDir]);
  }
});

test("an orchestration failure still tears the proxy down and keeps record.proxy", async () => {
  const storeDir = tempDir("vito-proxy-store-");
  writeStore(storeDir);
  const repo = initTempRepo();
  const runsDir = tempDir("vito-proxy-runs-");
  const { docker: proxyDocker, handle } = await startCapturedProxy({ storeDir });
  const out = sink();
  const err = sink();
  try {
    const exitCode = await main(["explode the worktree"], {
      repoRoot: repo,
      runsDir,
      out,
      err,
      startProxy: async () => handle,
      createSandboxImpl: async () => {
        throw new Error("worktree add exploded");
      },
      now: FIXED_NOW,
    });
    assert.equal(exitCode, 0);
    assert.match(err.text, /run \S+ failed: worktree add exploded/);

    const runId = readdirSync(runsDir)[0];
    const record = readRunRecord(runsDir, runId);
    assert.equal(record.status, "failed");
    assert.match(record.exitReason, /worktree add exploded/);
    assert.deepEqual(record.proxy, { runId: handle.runId, network: handle.network, container: handle.container }, "the record distinguishes: the proxy WAS up, so this failure is not a store failure");

    const joined = proxyDocker.calls.map((c) => c.join(" "));
    assert.ok(joined.some((c) => c.startsWith(`rm -f ${handle.container}`)), "the failure path tears the sidecar down");
    assert.ok(joined.some((c) => c.startsWith(`network rm ${handle.network}`)));
  } finally {
    cleanup([storeDir, repo, runsDir]);
  }
});
