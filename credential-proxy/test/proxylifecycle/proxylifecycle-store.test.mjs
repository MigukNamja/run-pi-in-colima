import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { loadKeys, loadStore } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { writeStore } from "../../src/proxylifecycle/proxylifecycle-store.mjs";
import { tempDir } from "./proxylifecycle-fixture.mjs";

const STORE_V1 = { version: 1, providers: { a: { upstream: "https://x/v1", port: 8081, local: true, apiKeyEnv: "A_KEY" } } };

function inStoreDir(run) {
  const dir = tempDir("pl-store-");
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function storeWith(dir, provider) {
  writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 8081, ...provider } } }));
}

test("loadStore: an absent or unreadable store names the command that creates it", () => {
  inStoreDir((dir) => {
    assert.throws(() => loadStore(dir), /bin\/bootstrap-store\.sh once[\s\S]*bin\/migrate-proxy-stage1\.sh/);
    writeFileSync(join(dir, "providers.json"), "{not json");
    assert.throws(() => loadStore(dir), /not valid JSON/);
  });
});

test("loadStore: a malformed provider document is refused field by field", () => {
  inStoreDir((dir) => {
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 2, providers: { a: { upstream: "https://x/v1", port: 8081 } } }));
    assert.throws(() => loadStore(dir), /version-1 provider store/);
    storeWith(dir, { port: 80 });
    assert.throws(() => loadStore(dir), /invalid port/);
    storeWith(dir, { local: "false" });
    assert.throws(() => loadStore(dir), /local must be true or false \(got "false"\)/, "a stringy boolean is a refusal, never a truthy transport switch");
  });
});

test("loadStore: an apiKeyEnv is a NAME-shaped identifier or nothing", () => {
  inStoreDir((dir) => {
    storeWith(dir, { apiKeyEnv: "1BAD NAME" });
    assert.throws(() => loadStore(dir), /apiKeyEnv must be a NAME-shaped env identifier or null \(got "1BAD NAME"\)/);
    storeWith(dir, { apiKeyEnv: "" });
    assert.throws(() => loadStore(dir), /apiKeyEnv/);
    storeWith(dir, { local: true, apiKeyEnv: "OK_NAME_1" });
    assert.equal(loadStore(dir).providers.a.local, true, "a bare boolean local and a NAME-shaped apiKeyEnv load clean");
  });
});

test("loadStore: an upstream is an http(s) URL", () => {
  inStoreDir((dir) => {
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "ftp://x/v1", port: 8081 } } }));
    assert.throws(() => loadStore(dir), /http:\/\/ or https:\/\//);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "not a url at all", port: 8081 } } }));
    assert.throws(() => loadStore(dir), /is not a valid URL/, "a malformed upstream refuses at load as ProxyConfigError, not a raw TypeError at config generation");
  });
});

test("loadKeys: the key file is 0600 and every value is non-empty", () => {
  inStoreDir((dir) => {
    assert.throws(() => loadKeys(dir), /no provider key file at .*provider-keys\.env — run bin\/migrate-proxy-stage1\.sh/);
    const keysFile = join(dir, "provider-keys.env");
    writeFileSync(keysFile, "K=v\n", { mode: 0o644 });
    assert.throws(() => loadKeys(dir), /not 0600/);
    chmodSync(keysFile, 0o600);
    writeFileSync(keysFile, "K=\n");
    assert.throws(() => loadKeys(dir), /empty value/);
    writeFileSync(keysFile, "K=v\n");
    assert.deepEqual(loadKeys(dir), { K: "v" });
  });
});

test("writeStore: both files land 0600 with no staged copy left, and a failure during the keys stage cannot have touched the store", () => {
  const dir = tempDir("pl-write-");
  try {
    writeStore(dir, STORE_V1, { A_KEY: "sk-first" });
    const keysFile = join(dir, "provider-keys.env");
    const storeFile = join(dir, "providers.json");
    const other = { version: 1, providers: { b: { upstream: "https://y/v1", port: 8082, local: true, apiKeyEnv: "B_KEY" } } };
    assert.deepEqual(readdirSync(dir).sort(), ["provider-keys.env", "providers.json"], "no <file>.<pid>.tmp is left beside the store");
    for (const file of [storeFile, keysFile]) {
      assert.equal(statSync(file).mode & 0o777, 0o600, `${basename(file)} is 0600 after the rename`);
    }
    assert.deepEqual(loadKeys(dir), { A_KEY: "sk-first" });

    writeStore(dir, STORE_V1, { A_KEY: "sk-second" });
    assert.deepEqual(loadKeys(dir), { A_KEY: "sk-second" }, "a second write replaces the staged copy rather than appending to it");
    assert.deepEqual(readdirSync(dir).sort(), ["provider-keys.env", "providers.json"], "a replaced write stages nothing it did not rename");

    const exploding = { get A_KEY() { throw new Error("the keys stage refused"); } };
    assert.throws(() => writeStore(dir, other, exploding), /the keys stage refused/);
    assert.deepEqual(loadStore(dir).providers, STORE_V1.providers, "the keys stage runs first, so a refusal there leaves the whole previous store readable");
    assert.deepEqual(loadKeys(dir), { A_KEY: "sk-second" });
    assert.deepEqual(readdirSync(dir).sort(), ["provider-keys.env", "providers.json"], "a refused write stages nothing it cannot rename");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeStore: a partway failure leaves keys and no store, the state bootstrap retries from", () => {
  const dir = tempDir("pl-store-");
  try {
    mkdirSync(join(dir, "providers.json"));
    assert.throws(() => writeStore(dir, { version: 1, providers: {} }, { K: "v" }), /EISDIR|is a directory/);
    assert.ok(existsSync(join(dir, "provider-keys.env")), "the keys file goes down first, so a failure behind it leaves keys and no store — refuseExistingStore keys on providers.json, so bootstrap retries from this state");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeStore: a stage that fails at the rename unlinks the copy it already staged", () => {
  const dir = tempDir("pl-fault-");
  try {
    writeStore(dir, STORE_V1, { A_KEY: "sk-first" });
    const keysFile = join(dir, "provider-keys.env");
    rmSync(keysFile);
    mkdirSync(keysFile);
    assert.throws(() => writeStore(dir, STORE_V1, { A_KEY: "sk-second" }), /EISDIR/);
    assert.deepEqual(
      readdirSync(dir).sort(),
      ["provider-keys.env", "providers.json"],
      "the refused write unlinks its <file>.<pid>.tmp instead of leaving it beside the store",
    );
  } finally {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});
