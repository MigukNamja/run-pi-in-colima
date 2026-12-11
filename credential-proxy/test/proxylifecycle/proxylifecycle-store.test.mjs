import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadKeys, loadStore } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { writeStore } from "../../src/proxylifecycle/proxylifecycle-store.mjs";
import { tempDir } from "./proxylifecycle-fixture.mjs";

test("loadStore/loadKeys: refusal shapes", () => {
  const dir = tempDir("pl-store-");
  try {
    assert.throws(() => loadStore(dir), /bin\/bootstrap-store\.sh once[\s\S]*bin\/migrate-proxy-stage1\.sh/);
    writeFileSync(join(dir, "providers.json"), "{not json");
    assert.throws(() => loadStore(dir), /not valid JSON/);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 2, providers: { a: { upstream: "https://x/v1", port: 8081 } } }));
    assert.throws(() => loadStore(dir), /version-1 provider store/);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 80 } } }));
    assert.throws(() => loadStore(dir), /invalid port/);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 8081, local: "false" } } }));
    assert.throws(() => loadStore(dir), /local must be true or false \(got "false"\)/, "a stringy boolean is a refusal, never a truthy transport switch");
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 8081, apiKeyEnv: "1BAD NAME" } } }));
    assert.throws(() => loadStore(dir), /apiKeyEnv must be a NAME-shaped env identifier or null \(got "1BAD NAME"\)/);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 8081, apiKeyEnv: "" } } }));
    assert.throws(() => loadStore(dir), /apiKeyEnv/);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "ftp://x/v1", port: 8081 } } }));
    assert.throws(() => loadStore(dir), /http:\/\/ or https:\/\//);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "not a url at all", port: 8081 } } }));
    assert.throws(() => loadStore(dir), /is not a valid URL/, "a malformed upstream refuses at load as ProxyConfigError, not a raw TypeError at config generation");
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 8081, local: true, apiKeyEnv: "OK_NAME_1" } } }));
    assert.equal(loadStore(dir).providers.a.local, true, "a bare boolean local and a NAME-shaped apiKeyEnv load clean");
    assert.throws(() => loadKeys(dir), /no provider key file at .*provider-keys\.env — run bin\/migrate-proxy-stage1\.sh/);
    const keysFile = join(dir, "provider-keys.env");
    writeFileSync(keysFile, "K=v\n", { mode: 0o644 });
    assert.throws(() => loadKeys(dir), /not 0600/);
    chmodSync(keysFile, 0o600);
    writeFileSync(keysFile, "K=\n");
    assert.throws(() => loadKeys(dir), /empty value/);
    writeFileSync(keysFile, "K=v\n");
    assert.deepEqual(loadKeys(dir), { K: "v" });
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
