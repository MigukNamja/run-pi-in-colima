import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deriveStoreFromModels, haproxyConfig, loadKeys, startProxyLifecycle, GH_RW_TOKEN_NAME, ghrwClientEnv, ghrwConfig, loadGhRwKeys, repoSlugFromRemote } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { GH_RW_DENIES } from "../../src/proxylifecycle/proxylifecycle-ghrw.mjs";
import { FIXTURE_MODELS, fakeDockerFor, tarOf, tempDir, writeStoreDir } from "./proxylifecycle-fixture.mjs";

const FAKE_RW = "ghfake-readwrite-token-1111";
const RW_KEYS = { [GH_RW_TOKEN_NAME]: FAKE_RW };
const store = () => deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
const PROVIDER_KEYS = "GREENPT_API_KEY=sk-greenpt-real\n";

function storeWithRw(dir, rwText = `${GH_RW_TOKEN_NAME}=${FAKE_RW}\n`) {
  const storeDir = join(dir, "store");
  writeStoreDir(storeDir, store(), PROVIDER_KEYS);
  if (rwText !== null) writeFileSync(join(storeDir, "github-rw.env"), rwText, { mode: 0o600 });
  return storeDir;
}

function dockerWithRw(storeDir, { extraNet = "", psOut = "" } = {}) {
  const main = fakeDockerFor(haproxyConfig(store(), loadKeys(storeDir)));
  const rwTar = tarOf(ghrwConfig(RW_KEYS));
  let net = "";
  const calls = [];
  const fn = (args) => {
    calls.push(args);
    const key = args.join(" ");
    if (args[0] === "network" && args[1] === "create") net = args[args.length - 1];
    if (args[0] === "ps") return psOut;
    if (key.includes("haproxy.cfg -") && key.includes("rpi-ghrw-")) return rwTar;
    if (args[0] === "inspect" && key.includes("Networks")) return `${net} ${extraNet}`;
    return main(args);
  };
  fn.calls = calls;
  return fn;
}

test("ghrw config: its own token name, writes admitted, guard denies for admin classes", () => {
  const cfg = ghrwConfig(RW_KEYS);
  assert.ok(cfg.includes("${GH_READWRITE_TOKEN}") && cfg.includes("env(GH_READWRITE_TOKEN)"));
  assert.ok(!cfg.includes("GH_READONLY_TOKEN") && !cfg.includes(FAKE_RW));
  assert.ok(!cfg.includes("is_push or is_pushq"), "git-receive-pack is admitted");
  assert.ok(!cfg.includes("is_gql has_mutation"), "GraphQL mutations are admitted");
  assert.ok(!cfg.includes("is_api is_write !is_gql"), "REST writes are admitted");
  assert.match(cfg, /http-request del-header Authorization/);
  for (const line of GH_RW_DENIES) assert.ok(cfg.includes(line), line);
  assert.throws(() => ghrwConfig({ GH_READONLY_TOKEN: "x" }), /needs a non-empty GH_READWRITE_TOKEN/);
});

test("ghrw client env: token names empty, git rewritten to the sidecar, CA scoped to its URL", () => {
  const env = ghrwClientEnv("/home/agent/.rpi-ghrw/ca.crt");
  assert.equal(env.GH_TOKEN, "");
  assert.equal(env.GH_ENTERPRISE_TOKEN, "");
  assert.equal(env.GH_HOST, "ghrwproxy:8443");
  const n = Number(env.GIT_CONFIG_COUNT);
  const pairs = Array.from({ length: n }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
  const rewrites = pairs.filter(([k]) => k === "url.https://ghrwproxy:8443/.insteadOf").map(([, v]) => v);
  assert.deepEqual(rewrites.sort(), ["git@github.com/", "git@github.com:", "https://github.com/", "ssh://git@github.com/", "ssh://git@github.com:22/"]);
  assert.ok(pairs.some(([k, v]) => k === "http.https://ghrwproxy:8443/.sslCAInfo" && v === "/home/agent/.rpi-ghrw/ca.crt"));
  assert.ok(pairs.some(([k, v]) => k === "credential.https://ghrwproxy:8443/.helper" && v === ""), "the baked helper stays silent for the sidecar");
  assert.ok(!Object.values(env).some((v) => v.includes(FAKE_RW)));
});

test("loadGhRwKeys: absent is null; wrong mode, extra names and empty values refuse", () => {
  const dir = tempDir("pl-rw-");
  const storeDir = storeWithRw(dir, null);
  assert.equal(loadGhRwKeys(storeDir), null);
  const file = join(storeDir, "github-rw.env");
  writeFileSync(file, `${GH_RW_TOKEN_NAME}=${FAKE_RW}\n`, { mode: 0o644 });
  assert.throws(() => loadGhRwKeys(storeDir), /not 0600/);
  writeFileSync(file, `${GH_RW_TOKEN_NAME}=${FAKE_RW}\nGREENPT_API_KEY=x\n`);
  chmodSync(file, 0o600);
  assert.throws(() => loadGhRwKeys(storeDir), /exactly one non-empty GH_READWRITE_TOKEN/);
  writeFileSync(file, `${GH_RW_TOKEN_NAME}= \n`);
  assert.throws(() => loadGhRwKeys(storeDir), /exactly one/);
  writeFileSync(file, `${GH_RW_TOKEN_NAME}=${FAKE_RW}\n`);
  try {
    chmodSync(file, 0o000);
    assert.throws(() => loadGhRwKeys(storeDir), /could not be opened[\s\S]*chmod 600/);
  } finally {
    chmodSync(file, 0o600);
  }
  const notADir = join(dir, "a-file-not-a-dir");
  writeFileSync(notADir, "x");
  assert.throws(() => loadGhRwKeys(notADir), (e) => {
    assert.notEqual(e.code, "ENOENT", "a store path that is not a directory is not the absent-file case");
    assert.doesNotMatch(e.message, /chmod 600/, "and it is not told to chmod a path it cannot open for that reason");
    return true;
  });
  assert.deepEqual(loadGhRwKeys(storeDir), RW_KEYS);
});

test("the AFK key file refuses the read-write token, so the AFK sidecar's --env-file cannot carry it", () => {
  const dir = tempDir("pl-rw-");
  const storeDir = join(dir, "store");
  writeStoreDir(storeDir, store(), `${PROVIDER_KEYS}${GH_RW_TOKEN_NAME}=${FAKE_RW}\n`);
  assert.throws(() => loadKeys(storeDir), /belongs only in .*github-rw\.env/);
});

test("startProxyLifecycle without githubRw: never touches github-rw.env and probes the run network for a route", async () => {
  const dir = tempDir("pl-rw-");
  const storeDir = storeWithRw(dir);
  const docker = dockerWithRw(storeDir);
  const life = await startProxyLifecycle({ storeDir, docker, noSignalHandlers: true });
  assert.equal(life.githubRw, null);
  assert.ok(!docker.calls.some((c) => c.join(" ").includes("github-rw.env")), "the AFK-shaped start never names the read-write env-file");
  assert.ok(docker.calls.some((c) => c[0] === "ps" && c.includes(`network=${life.network}`) && c.includes("label=runpi.ghrw")), "network membership is probed, not just env-files");
  await life.teardown();
});

test("startProxyLifecycle without githubRw refuses a network that carries the read-write sidecar", async () => {
  const dir = tempDir("pl-rw-");
  const storeDir = storeWithRw(dir);
  const docker = dockerWithRw(storeDir, { psOut: "rpi-ghrw-abcd1234\n" });
  await assert.rejects(startProxyLifecycle({ storeDir, docker, noSignalHandlers: true }), /route to the read-write GitHub sidecar/);
});

function rwFixture() {
  const dir = tempDir("pl-rw-");
  const storeDir = storeWithRw(dir);
  const docker = dockerWithRw(storeDir);
  return { dir, storeDir, docker, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}

async function startedSides(f) {
  const life = await startProxyLifecycle({ storeDir: f.storeDir, docker: f.docker, githubRw: true, noSignalHandlers: true });
  const creates = f.docker.calls.filter((c) => c[0] === "create");
  assert.equal(creates.length, 2, `the start creates exactly the model and the read-write sidecar, saw ${JSON.stringify(creates.map((c) => c.slice(0, 3)))}`);
  const route = life.githubRw;
  assert.ok(creates.length === 2 && route.caFile.length > 0, `the asked-for read-write route comes back with a certificate file to mount (${JSON.stringify({ creates: creates.length, caFile: route.caFile })})`);
  return { life, creates, main: creates[0], rw: creates[1], caFile: route.caFile, docker: f.docker };
}

test("startProxyLifecycle with githubRw: the read-write sidecar gets its own env-file and the model sidecar does not", async () => {
  const f = rwFixture();
  try {
    const { creates, main, rw } = await startedSides(f);
    assert.ok(main.includes(join(f.storeDir, "provider-keys.env")) && !main.includes(join(f.storeDir, "github-rw.env")), "the model sidecar never loads the read-write file");
    assert.ok(rw.includes(join(f.storeDir, "github-rw.env")) && !rw.includes(join(f.storeDir, "provider-keys.env")), "the read-write sidecar never loads the provider keys");
    assert.ok(rw.includes("runpi.ghrw=1"), "the read-write sidecar carries its role label");
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle with githubRw: the read-write sidecar joins the run network under its own alias", async () => {
  const f = rwFixture();
  try {
    const { life, rw } = await startedSides(f);
    assert.equal(rw[rw.indexOf("--network") + 1], life.network, "the read-write sidecar joins the run's own network");
    assert.equal(rw[rw.indexOf("--network-alias") + 1], "ghrwproxy", "the read-write sidecar answers under its own alias");
    assert.equal(life.githubRw.env.GH_TOKEN, "", "the handle never carries the token");
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle with githubRw: the read-write CA is mounted into the sandbox and removed with the run", async () => {
  const f = rwFixture();
  try {
    const { life } = await startedSides(f);
    assert.deepEqual(life.githubRw.mounts, [{ hostPath: life.githubRw.caFile, sandboxPath: "/home/agent/.rpi-ghrw/ca.crt", readonly: true }], "the CA is mounted read-only at the path the client reads");
    assert.match(readFileSync(life.githubRw.caFile, "utf8"), /BEGIN CERTIFICATE/);
    assert.ok(!JSON.stringify(life.githubRw).includes(FAKE_RW), "the handle never carries the token");
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle with githubRw: teardown removes the read-write CA and both sidecars", async () => {
  const f = rwFixture();
  const { life, docker, caFile } = await startedSides(f);
  await life.teardown();
  assert.ok(!existsSync(caFile), "teardown removes the CA and its dir");
  const rms = docker.calls.filter((c) => c[0] === "rm").map((c) => c[2]);
  assert.ok(rms.some((n) => n.startsWith("rpi-ghrw-")) && rms.some((n) => !n.startsWith("rpi-ghrw-")), "teardown removes both the model and the read-write sidecar");
});

test("startProxyLifecycle with githubRw: a sidecar on any extra network is refused and torn down", async () => {
  const dir = tempDir("pl-rw-");
  const storeDir = storeWithRw(dir);
  const docker = dockerWithRw(storeDir, { extraNet: "rpi-proxy-afk0" });
  await assert.rejects(startProxyLifecycle({ storeDir, docker, githubRw: true, noSignalHandlers: true }), /expected exactly/);
  const rms = docker.calls.filter((c) => c[0] === "rm").map((c) => c[2]);
  assert.ok(rms.some((n) => n.startsWith("rpi-ghrw-")), "the read-write sidecar is removed");
  assert.ok(docker.calls.some((c) => c[0] === "network" && c[1] === "rm"), "and so is the run network");
});

test("startProxyLifecycle with githubRw and no github-rw.env: no second sidecar, handle says so", async () => {
  const dir = tempDir("pl-rw-");
  const storeDir = storeWithRw(dir, null);
  const docker = dockerWithRw(storeDir);
  const life = await startProxyLifecycle({ storeDir, docker, githubRw: true, noSignalHandlers: true });
  assert.equal(life.githubRw, null);
  assert.equal(docker.calls.filter((c) => c[0] === "create").length, 1);
  await life.teardown();
});

test("a sidecar directory the filesystem will not release refuses the teardown and says what is inside it", async () => {
  const dir = tempDir("pl-rw-");
  const storeDir = storeWithRw(dir);
  const docker = dockerWithRw(storeDir);
  const life = await startProxyLifecycle({ storeDir, docker, githubRw: true, noSignalHandlers: true });
  const configDir = dirname(life.githubRw.caFile);
  try {
    chmodSync(configDir, 0o500);
    const refusal = await life.teardown().then(() => null, (e) => e);
    assert.ok(refusal instanceof Error, "a directory the removal could not take down refuses the teardown instead of reporting success");
    assert.match(refusal.message, /rmSync refused it/);
    assert.ok(refusal.message.includes(configDir), `the refusal names the directory that survived (${configDir})`);
    assert.match(refusal.message, /its CA material is still inside/);
    assert.ok(existsSync(configDir), "and the directory it names is the one still standing");
    assert.ok(docker.calls.some((c) => c[0] === "rm" && c[1] === "-f" && c[2].startsWith("rpi-ghrw-")), "the sidecar holding the read-write token is taken down before the directory it cannot remove");
  } finally {
    chmodSync(configDir, 0o700);
  }
});

test("internal run network: the read-write sidecar joins bridge and is allowed exactly {run network, bridge}", async () => {
  const dir = tempDir("pl-rw-");
  const storeDir = storeWithRw(dir);
  const docker = dockerWithRw(storeDir, { extraNet: "bridge" });
  const life = await startProxyLifecycle({ storeDir, docker, githubRw: true, internalNetwork: true, noSignalHandlers: true });
  assert.ok(docker.calls.some((c) => c.join(" ").startsWith("network connect bridge rpi-ghrw-")));
  await life.teardown();
});

test("ghrw client env: GH_REPO names the launch repo, and is absent when none is known", () => {
  assert.equal(ghrwClientEnv("/ca", "o/r").GH_REPO, "o/r");
  assert.equal("GH_REPO" in ghrwClientEnv("/ca"), false);
  for (const url of ["https://github.com/o/r.git", "https://github.com/o/r", "git@github.com:o/r.git", "ssh://git@github.com/o/r.git", "https://ghrwproxy:8443/o/r.git"]) {
    assert.equal(repoSlugFromRemote(url), "o/r", url);
  }
  assert.equal(repoSlugFromRemote(""), "");
  assert.equal(repoSlugFromRemote("/some/local/path"), "");
});
