import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { main } from "../spawn-one.mjs";
import { startCredProxy } from "../src/proxy.mjs";
import { readRunRecord } from "../src/run-record.mjs";
import { FIXED_NOW, cleanup, fakeDocker, makeFakeHandle, sink, tempDir, testCreateSandboxImpl } from "./proxy-fixture.mjs";
import { initTempRepo, writeStore } from "./proxy-scenario.mjs";

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("a store with a missing key fails loudly at spawn start: non-zero, store path named, nothing created", async () => {
  for (const keyLine of [null, `OTHER_KEY=not-the-requested-name`]) {
    const storeDir = tempDir("vito-proxy-store-");
    writeStore(storeDir, keyLine);
    const repo = initTempRepo();
    const runsDir = tempDir("vito-proxy-runs-");
    const proxyDocker = fakeDocker();
    const out = sink();
    const err = sink();
    try {
      const exitCode = await main(["never starts"], {
        repoRoot: repo,
        runsDir,
        out,
        err,
        storeDir,
        startProxy: (opts) => startCredProxy({ ...opts, docker: proxyDocker, noSignalHandlers: true }),
        now: FIXED_NOW,
      });
      assert.equal(exitCode, 1, `keyLine=${JSON.stringify(keyLine)} must exit non-zero`);
      assert.match(err.text, new RegExp(`${escapeRegExp(storeDir)}[/\\\\]provider-keys\\.env`), "the refusal names the store path");
      assert.equal(readdirSync(runsDir).length, 0, "no record is written — the spawn never started");
      assert.equal(proxyDocker.calls.length, 0, "no sidecar, no network — the refusal precedes any docker call");
    } finally {
      cleanup([storeDir, repo, runsDir]);
    }
  }
});

test("--no-proxy skips the store entirely and leaves record.proxy null", async () => {
  const repo = initTempRepo();
  const runsDir = tempDir("vito-proxy-runs-");
  const proxyDocker = fakeDocker();
  const out = sink();
  const err = sink();
  try {
    const exitCode = await main(["no credentials here", "--close", "--no-proxy"], {
      repoRoot: repo,
      runsDir,
      out,
      err,
      storeDir: join(repo, "no-store-here"),
      startProxy: (opts) => startCredProxy({ ...opts, docker: proxyDocker, noSignalHandlers: true }),
      createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()),
      now: FIXED_NOW,
    });
    assert.equal(exitCode, 0);
    assert.equal(err.text, "");
    const runId = readdirSync(runsDir)[0];
    const record = readRunRecord(runsDir, runId);
    assert.equal(record.status, "done");
    assert.equal(record.proxy, null);
    assert.equal(proxyDocker.calls.length, 0, "no store is read and nothing is started");
  } finally {
    cleanup([repo, runsDir]);
  }
});
