import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SESSION_DIR_IN_SANDBOX, makeProviderFactory } from "../spawn-one.mjs";
import { ProxyConfigError } from "../src/proxy.mjs";
import { KEYLESS_SENTINEL } from "../../../.sandcastle/proxylifecycle/proxylifecycle.mjs";
import { SANDBOX_REPO_DIR, cleanup, envValuesOf, fakeDocker, startCapturedProxy, tempDir, volumeArgsOf } from "./proxy-fixture.mjs";
import { FORWARD_TOKEN, SENTINEL_KEY_VALUE, initTempRepo, writeStore } from "./proxy-scenario.mjs";

test("the sandbox launch joins the proxy network and carries no provider key", async () => {
  const storeDir = tempDir("vito-proxy-store-");
  writeStore(storeDir);
  const repo = initTempRepo();
  const { docker: proxyDocker, handle } = await startCapturedProxy({ storeDir });
  const sandboxDocker = fakeDocker();
  try {
    const factory = makeProviderFactory({
      imageName: "test-image",
      mounts: [{ hostPath: join(repo, ".sandcastle", "models.json"), sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true }],
      proxy: handle,
      deps: { runDocker: sandboxDocker },
    });
    const identity = await factory({ runId: "20261108-193000-aa11", task: "t", createdAt: "2026-11-08T19:30:00.000Z", env: { PI_CODING_AGENT_SESSION_DIR: SESSION_DIR_IN_SANDBOX } });
    await identity.provider.create({
      worktreePath: join(repo, "wt"),
      hostRepoPath: repo,
      mounts: [{ hostPath: join(repo, "wt"), sandboxPath: SANDBOX_REPO_DIR }],
      env: identity.provider.env,
    });

    const runArgs = sandboxDocker.calls.find((c) => c[0] === "run");
    assert.ok(runArgs, "sandbox launch captured");
    const networkAt = runArgs.indexOf("--network");
    assert.notEqual(networkAt, -1, "the launch must carry --network");
    assert.equal(runArgs[networkAt + 1], handle.network, "the sandbox joins exactly the proxy's per-run network");
    assert.equal(runArgs.indexOf("--network", networkAt + 1), -1, "no second --network");

    const envValues = envValuesOf(runArgs);
    const envNames = envValues.map((v) => v.split("=")[0]).sort();
    assert.deepEqual(envNames, ["GH_TOKEN", "HOME", "PI_CODING_AGENT_SESSION_DIR"]);
    assert.ok(envValues.includes(`GH_TOKEN=${FORWARD_TOKEN}`), "the forward crosses");
    assert.ok(!envValues.some((v) => v.includes(SENTINEL_KEY_VALUE)), "no provider key value crosses");
    assert.ok(!runArgs.includes("--env-file"), "no provider-keys file reaches the sandbox launch");
    assert.ok(!sandboxDocker.calls.map((c) => c.join(" ")).join("\n").includes(SENTINEL_KEY_VALUE), "the key value appears nowhere in the sandbox docker argv");

    const modelsMount = volumeArgsOf(runArgs).find((v) => v.endsWith("/home/agent/.sandcastle-config/models.json:ro,z"));
    assert.ok(modelsMount, "models.json is mounted read-only");
    const mountedText = readFileSync(modelsMount.split(":")[0], "utf8");
    assert.ok(mountedText.includes(KEYLESS_SENTINEL), "the sandbox config keeps the keyless sentinel");
    assert.ok(!mountedText.includes(SENTINEL_KEY_VALUE), "and carries no real key");
  } finally {
    await handle.teardown();
    cleanup([storeDir, repo]);
  }
});

test("makeProviderFactory: no proxy means a bare env and no --network on the launch", async () => {
  const repo = initTempRepo();
  const docker = fakeDocker();
  try {
    const factory = makeProviderFactory({ imageName: "test-image", mounts: [], proxy: null, deps: { runDocker: docker } });
    const identity = await factory({ runId: "20261108-193000-bb22", task: "t", createdAt: "c", env: { PI_CODING_AGENT_SESSION_DIR: SESSION_DIR_IN_SANDBOX } });
    assert.deepEqual(identity.provider.env, { PI_CODING_AGENT_SESSION_DIR: SESSION_DIR_IN_SANDBOX });
    await identity.provider.create({
      worktreePath: join(repo, "wt"),
      hostRepoPath: repo,
      mounts: [{ hostPath: join(repo, "wt"), sandboxPath: SANDBOX_REPO_DIR }],
      env: identity.provider.env,
    });
    const runArgs = docker.calls.find((c) => c[0] === "run");
    assert.ok(runArgs);
    assert.equal(runArgs.includes("--network"), false);
    const envNames = envValuesOf(runArgs).map((v) => v.split("=")[0]).sort();
    assert.deepEqual(envNames, ["HOME", "PI_CODING_AGENT_SESSION_DIR"], "the ambient environment never crosses");
    assert.equal(new ProxyConfigError("x") instanceof Error, true);
  } finally {
    cleanup([repo]);
  }
});
