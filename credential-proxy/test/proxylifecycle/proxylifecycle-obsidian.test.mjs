import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { deriveStoreFromModels, haproxyConfig, loadKeys, startProxyLifecycle, loadObsidianKeys, obsidianConfig, obsidianClientEnv } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_MODELS, fakeDockerFor, tarOf, tempDir, writeStoreDir } from "./proxylifecycle-fixture.mjs";

const FAKE = "obsfake-key-2222";
const KEYS = { OBSIDIAN_API_KEY: FAKE };
const store = () => deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });

function storeWithObsidian(dir, text = `OBSIDIAN_API_KEY=${FAKE}\n`) {
  const storeDir = join(dir, "store");
  writeStoreDir(storeDir, store(), "GREENPT_API_KEY=sk-greenpt-real\n");
  if (text !== null) writeFileSync(join(storeDir, "obsidian.env"), text, { mode: 0o600 });
  return storeDir;
}

function dockerWith(storeDir, { extraNet = "", psOut = "" } = {}) {
  const main = fakeDockerFor(haproxyConfig(store(), loadKeys(storeDir)));
  const tar = tarOf(obsidianConfig(KEYS));
  let net = "";
  const calls = [];
  const fn = (args) => {
    calls.push(args);
    const key = args.join(" ");
    if (args[0] === "network" && args[1] === "create") net = args[args.length - 1];
    if (args[0] === "ps") return key.includes("label=runpi.obsidian") ? psOut : "";
    if (key.includes("haproxy.cfg -") && key.includes("rpi-obsidian-")) return tar;
    if (args[0] === "inspect" && key.includes("Networks")) return `${net} ${extraNet}`;
    return main(args);
  };
  fn.calls = calls;
  return fn;
}

test("obsidian config: bearer from env, allowlist of four routes, everything else 403, TLS to the plugin unverified", () => {
  const cfg = obsidianConfig(KEYS);
  assert.ok(cfg.includes("${OBSIDIAN_API_KEY}") && !cfg.includes(FAKE));
  for (const line of ["http-request allow if METH_GET is_root", "http-request allow if METH_GET is_vault", "http-request allow if METH_PUT is_vault_file", "http-request allow if METH_POST is_search"]) assert.ok(cfg.includes(line), line);
  assert.ok(cfg.indexOf("http-request del-header Authorization") < cfg.indexOf("set-header Authorization"));
  assert.ok(cfg.indexOf("set-header Authorization") < cfg.indexOf("http-request allow"), "headers are set before the first allow ends the rule list");
  assert.ok(cfg.indexOf("http-request allow") < cfg.indexOf("http-request deny deny_status 403\n"), "the closed default follows the allows");
  assert.match(cfg, /server upstream host\.docker\.internal:27124 ssl verify none/);
  assert.throws(() => obsidianConfig({}), /needs a non-empty OBSIDIAN_API_KEY/);
});

test("obsidian client env points at the sidecar alias and carries no key", () => {
  const env = obsidianClientEnv();
  assert.deepEqual(env, { OBSIDIAN_API_URL: "http://obsidianproxy:27123" });
});

test("loadObsidianKeys: absent is null; wrong mode, extra names and empty values refuse", () => {
  const storeDir = storeWithObsidian(tempDir("pl-obs-"), null);
  assert.equal(loadObsidianKeys(storeDir), null);
  const file = join(storeDir, "obsidian.env");
  writeFileSync(file, `OBSIDIAN_API_KEY=${FAKE}\n`, { mode: 0o644 });
  assert.throws(() => loadObsidianKeys(storeDir), /not 0600/);
  writeFileSync(file, `OBSIDIAN_API_KEY=${FAKE}\nGH_TOKEN=x\n`);
  chmodSync(file, 0o600);
  assert.throws(() => loadObsidianKeys(storeDir), /exactly one non-empty OBSIDIAN_API_KEY/);
  writeFileSync(file, "OBSIDIAN_API_KEY= \n");
  assert.throws(() => loadObsidianKeys(storeDir), /exactly one/);
  writeFileSync(file, `OBSIDIAN_API_KEY=${FAKE}\n`);
  assert.deepEqual(loadObsidianKeys(storeDir), KEYS);
});

test("AFK-shaped start never names obsidian.env, probes for a route and refuses one", async () => {
  const storeDir = storeWithObsidian(tempDir("pl-obs-"));
  const docker = dockerWith(storeDir);
  const life = await startProxyLifecycle({ storeDir, docker, noSignalHandlers: true });
  assert.equal(life.obsidian, null);
  assert.ok(!docker.calls.some((c) => c.join(" ").includes("obsidian.env")));
  assert.ok(docker.calls.some((c) => c[0] === "ps" && c.includes("label=runpi.obsidian")));
  await life.teardown();
  await assert.rejects(startProxyLifecycle({ storeDir, docker: dockerWith(storeDir, { psOut: "rpi-obsidian-abcd\n" }), noSignalHandlers: true }), /route to the Obsidian sidecar/);
});

test("obsidian start: its own sidecar and env-file, run network only, handle carries no key", async () => {
  const storeDir = storeWithObsidian(tempDir("pl-obs-"));
  const docker = dockerWith(storeDir);
  const life = await startProxyLifecycle({ storeDir, docker, obsidian: true, noSignalHandlers: true });
  const [main, obs] = docker.calls.filter((c) => c[0] === "create");
  assert.ok(main.includes(join(storeDir, "provider-keys.env")) && !main.includes(join(storeDir, "obsidian.env")));
  assert.ok(obs.includes(join(storeDir, "obsidian.env")) && !obs.includes(join(storeDir, "provider-keys.env")));
  assert.equal(obs[obs.indexOf("--network") + 1], life.network);
  assert.equal(obs[obs.indexOf("--network-alias") + 1], "obsidianproxy");
  assert.ok(obs.includes("runpi.obsidian=1"));
  assert.equal(life.obsidian.env.OBSIDIAN_API_URL, "http://obsidianproxy:27123");
  assert.ok(!JSON.stringify(life.obsidian).includes(FAKE));
  await life.teardown();
  assert.ok(docker.calls.filter((c) => c[0] === "rm").some((c) => c[2].startsWith("rpi-obsidian-")));
});

test("obsidian start: no obsidian.env means no sidecar; an extra network is refused and torn down", async () => {
  const none = storeWithObsidian(tempDir("pl-obs-"), null);
  const life = await startProxyLifecycle({ storeDir: none, docker: dockerWith(none), obsidian: true, noSignalHandlers: true });
  assert.equal(life.obsidian, null);
  await life.teardown();
  const storeDir = storeWithObsidian(tempDir("pl-obs-"));
  const docker = dockerWith(storeDir, { extraNet: "rpi-proxy-afk0" });
  await assert.rejects(startProxyLifecycle({ storeDir, docker, obsidian: true, noSignalHandlers: true }), /expected exactly/);
  assert.ok(docker.calls.filter((c) => c[0] === "rm").some((c) => c[2].startsWith("rpi-obsidian-")));
});
