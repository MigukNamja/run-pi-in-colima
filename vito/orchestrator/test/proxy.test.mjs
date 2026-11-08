import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "@ai-hero/sandcastle";
import { FORWARD_NAMES, ProxyConfigError, proxySummaryOf, startCredProxy } from "../src/proxy.mjs";
import { KEYLESS_SENTINEL, NETWORK_ALIAS, PROXY_LABEL, PROXY_LABEL_STAGE } from "../../../.sandcastle/proxylifecycle.mjs";
import { SESSION_DIR_IN_SANDBOX, main, makeProviderFactory } from "../spawn-one.mjs";
import { readRunRecord, runRecordPath } from "../src/run-record.mjs";

const SANDBOX_REPO_DIR = "/home/agent/workspace";
const SENTINEL_KEY_NAME = "SENTINEL_PROVIDER_KEY";
const SENTINEL_KEY_VALUE = "sk-sentinel-NEVER-IN-THE-SANDBOX-9f2c1a";
const FORWARD_TOKEN = "gho-forward-only-4d119e";
const STORE = {
  version: 1,
  image: "haproxy:3.4-alpine",
  portBase: 8081,
  providers: {
    greenpt: { port: 8081, upstream: "https://api.greenpt.example/v1", apiKeyEnv: SENTINEL_KEY_NAME, local: false },
  },
};

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function writeStore(storeDir, keyLine = `${SENTINEL_KEY_NAME}=${SENTINEL_KEY_VALUE}`) {
  mkdirSync(storeDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(storeDir, "providers.json"), JSON.stringify(STORE, null, 2) + "\n", { mode: 0o600 });
  if (keyLine !== null) writeFileSync(join(storeDir, "provider-keys.env"), `${keyLine}\n`, { mode: 0o600 });
  writeFileSync(join(storeDir, "forwards.env"), `GH_TOKEN=${FORWARD_TOKEN}\n`, { mode: 0o600 });
}

function fakeDocker() {
  const calls = [];
  let copiedConfig = null;
  const fn = (args) => {
    calls.push(args);
    if (args[0] === "cp") {
      if (args[args.length - 1] === "-") {
        const header = Buffer.alloc(512);
        const name = "usr/local/etc/haproxy/haproxy.cfg";
        header.write(name, 0);
        header.write((0o644).toString(8).padStart(7, "0") + "\0", 100, "ascii");
        header.write(copiedConfig.length.toString(8).padStart(11, "0") + " ", 124, "ascii");
        header.write("ustar", 257, "ascii");
        header.write("00", 263, "ascii");
        const data = Buffer.from(copiedConfig, "utf8");
        const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
        return Buffer.concat([header, data, pad]).toString("latin1");
      }
      copiedConfig = readFileSync(args[1], "utf8");
      return "";
    }
    if (args[0] === "inspect") return "true";
    return "";
  };
  fn.calls = calls;
  return fn;
}

function initTempRepo() {
  const repo = tempDir("vito-proxy-repo-");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.invalid"]);
  execFileSync("git", ["-C", repo, "config", "user.name", "test"]);
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  execFileSync("git", ["-C", repo, "add", "seed.txt"]);
  execFileSync("git", ["-C", repo, "commit", "-qm", "seed"]);
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  writeFileSync(
    join(repo, ".sandcastle", "models.json"),
    JSON.stringify({
      providers: {
        greenpt: {
          api: "openai-completions",
          baseUrl: `http://${NETWORK_ALIAS}:8081/v1`,
          apiKey: KEYLESS_SENTINEL,
          models: [{ id: "glm-5.3-flash" }],
        },
      },
    }) + "\n",
  );
  return repo;
}

const PI_LINES = [
  `{"type":"session","id":"proxy-test-session","version":"0.1.0"}`,
  `{"type":"agent_start","model":"test/model"}`,
];

function makeFakeHandle() {
  const calls = [];
  return {
    calls,
    exec: async (command, opts = {}) => {
      calls.push({ command, opts });
      for (const line of PI_LINES) opts.onLine?.(line);
      return { stdout: PI_LINES.join("\n") + "\n", stderr: "", exitCode: 0 };
    },
    close: async () => {
      calls.push({ close: true });
    },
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

const FIXED_NOW = () => new Date("2026-11-08T19:30:00Z");

function envValuesOf(runArgs) {
  return runArgs.flatMap((a, i) => (runArgs[i - 1] === "-e" ? [a] : []));
}

function volumeArgsOf(runArgs) {
  return runArgs.flatMap((a, i) => (runArgs[i - 1] === "-v" ? [a] : []));
}

function cleanup(dirs) {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

test("FORWARD_NAMES is the forwardable manifest", () => {
  assert.deepEqual(FORWARD_NAMES, ["GH_TOKEN", "TAILSCALE_AUTHKEY", "OBSIDIAN_API_KEY"]);
});

test("startCredProxy: one labeled network + sidecar, forwards cross, teardown removes both", async () => {
  const storeDir = tempDir("vito-proxy-store-");
  writeStore(storeDir);
  const docker = fakeDocker();
  try {
    const handle = await startCredProxy({ storeDir, docker, noSignalHandlers: true });
    try {
      assert.ok(handle.runId, "handle carries a runId");
      assert.match(handle.network, /^rpi-proxy-/);
      assert.equal(handle.container, handle.network);
      assert.deepEqual(handle.env, { GH_TOKEN: FORWARD_TOKEN });
      assert.deepEqual(proxySummaryOf(handle), { runId: handle.runId, network: handle.network, container: handle.container });

      const joined = docker.calls.map((c) => c.join(" "));
      assert.equal(joined.filter((c) => c.startsWith("network create")).length, 1, "exactly one network");
      const createCalls = joined.filter((c) => c.startsWith("create --name"));
      assert.equal(createCalls.length, 1, "exactly one sidecar");
      assert.ok(createCalls[0].includes(`--label ${PROXY_LABEL}=${PROXY_LABEL_STAGE}`), "the sidecar carries the credproxy label");
      assert.ok(createCalls[0].includes("--network-alias llmproxy"));
      assert.ok(createCalls[0].includes(`--network ${handle.network}`));
      assert.ok(createCalls[0].includes(`--env-file ${join(storeDir, "provider-keys.env")}`), "only the sidecar reads the key file");
      assert.ok(joined.some((c) => c.startsWith("cp ") && c.endsWith(" -")), "the config copy is verified before start");
      assert.ok(joined.some((c) => c.startsWith(`start ${handle.container}`)));
      const allArgv = joined.join("\n");
      assert.ok(!allArgv.includes(SENTINEL_KEY_VALUE), "the key value never rides a docker argv");
    } finally {
      const pre = docker.calls.length;
      await handle.teardown();
      await handle.teardown();
      const post = docker.calls.slice(pre).map((c) => c.join(" "));
      assert.equal(post.filter((c) => c.startsWith("rm -f rpi-proxy-")).length, 1, "sidecar removed exactly once");
      assert.ok(post.some((c) => c.startsWith(`network rm ${handle.network}`)), "network removed with the sidecar");
    }
  } finally {
    cleanup([storeDir]);
  }
});

async function startCapturedProxy(opts) {
  const docker = fakeDocker();
  const handle = await startCredProxy({ ...opts, docker, noSignalHandlers: true });
  return { docker, handle };
}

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
