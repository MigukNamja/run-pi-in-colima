import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/spawn-main.mjs";
import { initTempRepo, makeFakeHandle, sink, testCreateSandboxImpl } from "./spawn-one-fixture.mjs";

function repoWithModels() {
  const repo = initTempRepo();
  mkdirSync(join(repo, ".sandcastle"));
  writeFileSync(join(repo, ".sandcastle", "models.json"), "{}\n");
  return repo;
}

function runsTemp(name) {
  return mkdtempSync(join(tmpdir(), name));
}

function cleanup(repo, runsDir) {
  rmSync(repo, { recursive: true, force: true });
  rmSync(runsDir, { recursive: true, force: true });
}

test("main reports a branch-claim collision as a bare message with exit 1", async () => {
  const repo = repoWithModels();
  const runsDir = runsTemp("vito-claim-");
  mkdirSync(join(runsDir, "20261109-090000-seedrun"));
  writeFileSync(
    join(runsDir, "20261109-090000-seedrun", "record.json"),
    JSON.stringify({ id: "20261109-090000-seedrun", task: "seed", createdAt: "2026-11-09T09:00:00.000Z", status: "running", branch: "vito/collide" }),
  );
  const out = sink();
  const err = sink();
  try {
    const code = await main(["collide task", "--run-id", "collide", "--no-proxy"], {
      repoRoot: repo,
      runsDir,
      out,
      err,
      createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()),
      now: () => new Date("2026-11-09T12:00:00.000Z"),
    });
    assert.equal(code, 1);
    assert.match(err.text, /^branch 'vito\/collide' is already claimed by run '20261109-090000-seedrun' \(status running\)/, "the claim refusal rides out bare, without the ERROR: prefix");
  } finally {
    cleanup(repo, runsDir);
  }
});

test("main rethrows errors outside its classified set", async () => {
  const repo = repoWithModels();
  const runsDir = runsTemp("vito-rethrow-");
  const out = sink();
  const err = sink();
  try {
    await assert.rejects(
      main(["boom task"], {
        repoRoot: repo,
        runsDir,
        out,
        err,
        createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()),
        startProxy: async () => {
          throw new Error("cred store locked");
        },
        now: () => new Date("2026-11-09T12:00:00.000Z"),
      }),
      /cred store locked/,
    );
  } finally {
    cleanup(repo, runsDir);
  }
});

test("main tears down the proxy even when the teardown itself fails", async () => {
  const repo = repoWithModels();
  const runsDir = runsTemp("vito-teardown-");
  const out = sink();
  const err = sink();
  try {
    const code = await main(["teardown task"], {
      repoRoot: repo,
      runsDir,
      out,
      err,
      createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()),
      startProxy: async () => ({ env: {}, network: null, teardown: async () => { throw new Error("socket wedged"); } }),
      now: () => new Date("2026-11-09T12:00:00.000Z"),
    });
    assert.equal(code, 0, `expected exit 0 despite the teardown failure, got ${code}: ${err.text}`);
    assert.match(err.text, /proxy teardown failed: socket wedged/);
  } finally {
    cleanup(repo, runsDir);
  }
});
