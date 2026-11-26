import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPORT_SCRIPT, snapshotSecrets } from "../../src/cezarlaunch/cezarlaunch-export.mjs";

test("the snapshot carries only the store's json files", () => {
  const out = snapshotSecrets({ home: "/h", readdir: () => ["workspace.json", "p1.json", ".keychain-account", ".backend", "data.key", "../x.json"], readFile: (p) => `body:${p}` });
  assert.deepEqual(Object.keys(out), ["p1.json", "workspace.json"]);
  assert.equal(out["p1.json"], "body:/h/.cezar/secrets/p1.json");
});

test("a missing store is an empty snapshot and an unreadable one is refused", () => {
  const enoent = () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); };
  assert.deepEqual(snapshotSecrets({ home: "/h", readdir: enoent }), {});
  assert.throws(() => snapshotSecrets({ home: "/h", readdir: () => { throw Object.assign(new Error("x"), { code: "EACCES" }); } }), /stale secrets export/);
});

test("the in-container script runs the export key-absent and names no keychain value", () => {
  assert.match(EXPORT_SCRIPT, /"secrets", "export", "--out", "\/state\/secrets-export\.json"/);
  assert.match(EXPORT_SCRIPT, /CEZ_SECRETS_KEYCHAIN: "0"/);
  assert.doesNotMatch(EXPORT_SCRIPT, /HANDOFF/);
});
