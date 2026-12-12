import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { deriveStoreFromModels, haproxyConfig, loadKeys, loadStore, startProxyLifecycle, GITHUB_SENTINEL, GITHUB_TOKEN_NAME, githubClientEnv } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { writeGithubCa } from "../../src/proxylifecycle/proxylifecycle-github.mjs";
import * as twin from "../../../.sandcastle/proxylifecycle/proxylifecycle-github.mjs";
import * as source from "../../src/proxylifecycle/proxylifecycle-github.mjs";
import { FIXTURE_MODELS, fakeDockerFor, tempDir, writeStoreDir } from "./proxylifecycle-fixture.mjs";

const FAKE_TOKEN = "ghfake-readonly-token-0000";
const store = () => deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
const KEYS = { GREENPT_API_KEY: "sk-greenpt-real", [GITHUB_TOKEN_NAME]: FAKE_TOKEN };

test("github route: absent unless asked for, llm listeners unchanged", () => {
  const plain = haproxyConfig(store(), KEYS);
  assert.ok(!plain.includes("frontend github"));
  const withGh = haproxyConfig(store(), KEYS, { github: {} });
  assert.ok(withGh.startsWith(plain.trimEnd()), "the provider listeners render identically");
});

test("github route: rendered shape — TLS and plain binds, stripped client auth, token by placeholder", () => {
  const cfg = haproxyConfig(store(), KEYS, { github: {} });
  assert.match(cfg, /bind \*:8080\n/);
  assert.match(cfg, /bind \*:8443 ssl crt \/usr\/local\/etc\/haproxy\/ghproxy\.pem/);
  assert.match(cfg, /http-request del-header Authorization/);
  assert.ok(cfg.includes("${GH_READONLY_TOKEN}") && cfg.includes("env(GH_READONLY_TOKEN)"));
  assert.ok(!cfg.includes(FAKE_TOKEN), "token bytes never reach the config");
  for (const rule of ["is_push or is_pushq", "is_api is_write !is_gql", "is_gql has_mutation", "!is_api is_write !is_upload", "!is_api is_write !METH_POST"]) {
    assert.ok(cfg.includes(`deny deny_status 403 if ${rule}`), rule);
  }
  assert.match(cfg, /server upstream github\.com:443 ssl verify required/);
  assert.match(cfg, /server upstream api\.github\.com:443 ssl verify required/);
});

test("github route: GET /api/v3/meta is answered by the proxy after the denies and before the upstream", () => {
  const cfg = haproxyConfig(store(), KEYS, { github: {} });
  const ret = cfg.indexOf("http-request return status 200");
  assert.ok(ret > cfg.lastIndexOf("deny deny_status 403 if !is_api is_write !METH_POST"));
  assert.ok(ret < cfg.indexOf("use_backend gh_api"));
  assert.match(cfg, /acl is_meta path \/api\/v3\/meta\n/);
  assert.ok(cfg.includes(`string '{"installed_version":"3.21.0"}' if is_meta METH_GET`));
});

test("github route: refuses without the read-only token", () => {
  assert.throws(() => haproxyConfig(store(), { GREENPT_API_KEY: "sk-greenpt-real" }, { github: {} }), /needs a non-empty GH_READONLY_TOKEN/);
});

test("github client env: both GitHub token names are pinned to the sentinel", () => {
  const env = githubClientEnv("/x/ca.crt");
  assert.equal(env.GH_TOKEN, GITHUB_SENTINEL);
  assert.equal(env.GH_ENTERPRISE_TOKEN, GITHUB_SENTINEL);
  assert.equal(env.SSL_CERT_FILE, "/x/ca.crt");
  assert.equal(env.GH_HOST, "llmproxy:8443");
});

test("startProxyLifecycle: github token in the store hands out a CA file; teardown removes it and the dir", async () => {
  const dir = tempDir("pl-gh-");
  try {
    const storeDir = join(dir, "store");
    writeStoreDir(storeDir, store(), `GREENPT_API_KEY=sk-greenpt-real\n${GITHUB_TOKEN_NAME}=${FAKE_TOKEN}\n`);
    const cfgText = haproxyConfig(loadStore(storeDir), loadKeys(storeDir), { github: {}, npm: {} });
    const docker = fakeDockerFor(cfgText);
    const life = await startProxyLifecycle({ storeDir, docker, noSignalHandlers: true });
    assert.ok(existsSync(life.github.caFile));
    assert.match(readFileSync(life.github.caFile, "utf8"), /BEGIN CERTIFICATE/);
    assert.ok(!existsSync(join(life.configDir, "ca.key")), "the CA private key never outlives generation");
    assert.ok(docker.calls.some((c) => c[0] === "cp" && c[2].endsWith("/ghproxy.pem")), "the SAN cert reaches the sidecar");
    assert.ok(docker.calls.some((c) => c.includes("--env-file")), "the token reaches the sidecar through --env-file");
    await life.teardown();
    assert.ok(!existsSync(life.github.caFile) && !existsSync(life.configDir), "teardown removes the CA and the config dir");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeGithubCa: leaf verifies against the CA and carries the SAN names", () => {
  const dir = tempDir("pl-ca-");
  try {
    const { caFile, pemFile } = writeGithubCa(dir);
    const v = spawnSync("openssl", ["verify", "-CAfile", caFile, pemFile], { encoding: "utf8" });
    assert.equal(v.status, 0, v.stderr + v.stdout);
    const txt = spawnSync("openssl", ["x509", "-in", pemFile, "-noout", "-text"], { encoding: "utf8" }).stdout;
    assert.match(txt, /DNS:llmproxy/);
    assert.match(txt, /IP Address:127\.0\.0\.1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeGithubCa: a generation that fails partway leaves no private key behind", () => {
  const dir = tempDir("pl-ca-");
  try {
    mkdirSync(join(dir, "ca.crt"));
    assert.throws(() => writeGithubCa(dir), /openssl req failed/);
    assert.equal(existsSync(join(dir, "ca.key")), false, "the CA private key does not survive a generation that failed after it was written");
    assert.deepEqual(readdirSync(dir).sort(), ["ca.cnf", "ca.crt", "san.cnf"], "only the configs and the blocked output stay behind");
  } finally {
    rmSync(join(dir, "ca.crt"), { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("github route: the .sandcastle twin exports the source surface and renders the same lines", () => {
  assert.deepEqual(Object.keys(twin).sort(), Object.keys(source).sort());
  assert.deepEqual(twin.githubConfigLines({}, KEYS), source.githubConfigLines({}, KEYS));
  assert.deepEqual(twin.githubClientEnv("/ca.crt"), source.githubClientEnv("/ca.crt"));
});
