import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { haproxyConfig, haproxyValidate, loadKeys, loadStore, startProxyLifecycle } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { resolveToHostFlags } from "../../src/proxylifecycle/proxylifecycle-store.mjs";
import { fakeDockerFor, tempDir, writeStoreDir } from "./proxylifecycle-fixture.mjs";

const UPSTREAM = "https://studio.example.ts.net/v1";

function storeWith(resolveTo) {
  const entry = { port: 8084, upstream: UPSTREAM, apiKeyEnv: "SPLASH_API_KEY", local: false };
  if (resolveTo !== undefined) entry.resolveTo = resolveTo;
  return { version: 1, image: "haproxy:3.4-alpine", portBase: 8081, providers: { splash: entry } };
}

function fixture(resolveTo) {
  const dir = tempDir("pl-resolve-");
  const storeDir = join(dir, "store");
  writeStoreDir(storeDir, storeWith(resolveTo), "SPLASH_API_KEY=sk-splash\n");
  return { dir, storeDir, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}

function createCall(docker) {
  return docker.calls.find((c) => c[0] === "create");
}

test("resolveTo: the sidecar is created with an --add-host pin for the upstream hostname", async () => {
  const f = fixture("100.90.93.1");
  try {
    const cfgText = haproxyConfig(loadStore(f.storeDir), loadKeys(f.storeDir));
    const docker = fakeDockerFor(cfgText);
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true });
    const create = createCall(docker);
    const i = create.indexOf("studio.example.ts.net:100.90.93.1");
    assert.ok(i > 0 && create[i - 1] === "--add-host", "the upstream name is pinned to the resolveTo address");
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("resolveTo: absent adds only the host-gateway pin", async () => {
  const f = fixture(undefined);
  try {
    const cfgText = haproxyConfig(loadStore(f.storeDir), loadKeys(f.storeDir));
    const docker = fakeDockerFor(cfgText);
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true });
    const hosts = createCall(docker).filter((a, i, all) => all[i - 1] === "--add-host");
    assert.deepEqual(hosts, ["host.docker.internal:host-gateway"]);
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("resolveTo: a non-IPv4 value is refused at store load", () => {
  for (const bad of ["studio.example.ts.net", "300.1.1.1", 42, "100.90.93"]) {
    const f = fixture(bad);
    try {
      assert.throws(() => loadStore(f.storeDir), /resolveTo must be an IPv4 address or null/);
    } finally {
      f.dispose();
    }
  }
});

test("resolveTo: the certifying docker run carries the same --add-host pin", () => {
  const f = fixture("100.90.93.1");
  const stubDir = tempDir("pl-resolve-stub-");
  try {
    const argsFile = join(stubDir, "args");
    writeFileSync(join(stubDir, "docker"), `#!/bin/sh\nif [ "$3" = "-i" ]; then echo "$@" > ${argsFile}; exit 0; fi\necho "HAProxy version 3.4.7 stub"\n`, { mode: 0o755 });
    const store = loadStore(f.storeDir);
    const config = haproxyConfig(store, loadKeys(f.storeDir));
    haproxyValidate(config, { path: stubDir, addHostFlags: resolveToHostFlags(store) });
    assert.match(readFileSync(argsFile, "utf8"), /--add-host studio\.example\.ts\.net:100\.90\.93\.1/);
  } finally {
    f.dispose();
    rmSync(stubDir, { recursive: true, force: true });
  }
});
