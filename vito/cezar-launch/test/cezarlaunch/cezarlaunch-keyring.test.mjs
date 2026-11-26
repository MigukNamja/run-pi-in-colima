import { test } from "node:test";
import assert from "node:assert/strict";
import { keyringPackage, packageResolves, requireKeyringPackage } from "../../src/cezarlaunch/cezarlaunch-keyring.mjs";
import { startMain } from "../../src/cezarlaunch/cezarlaunch-startcli.mjs";

test("the platform package name follows the napi-rs naming", () => {
  assert.equal(keyringPackage({ platform: "darwin", arch: "arm64" }), "@napi-rs/keyring-darwin-arm64");
  assert.equal(keyringPackage({ platform: "linux", arch: "arm64" }), "@napi-rs/keyring-linux-arm64-gnu");
  assert.throws(() => keyringPackage({ platform: "plan9", arch: "x" }), /no keyring package is known/);
});

test("a tree installed for another OS is refused naming the tree, the package and npm ci", () => {
  const asked = [];
  assert.throws(
    () => requireKeyringPackage({ tree: "/f", platform: "darwin", arch: "arm64", resolves: (n) => { asked.push(n); return false; } }),
    (err) => /fork tree \/f/.test(err.message) && err.message.includes("@napi-rs/keyring-darwin-arm64") && err.message.includes("npm ci"),
  );
  assert.deepEqual(asked, ["@napi-rs/keyring-darwin-arm64"]);
});

test("a tree with the platform package passes", () => {
  assert.equal(requireKeyringPackage({ tree: "/f", platform: "darwin", arch: "arm64", resolves: () => true }), "@napi-rs/keyring-darwin-arm64");
});

test("the default resolve looks for the package manifest under the tree", () => {
  const seen = [];
  const fs = { existsSync: (p) => { seen.push(p); return true; } };
  assert.ok(packageResolves({ tree: "/f", name: "@napi-rs/keyring-darwin-arm64", fs }));
  assert.deepEqual(seen, ["/f/node_modules/@napi-rs/keyring-darwin-arm64/package.json"]);
});

test("start refuses a wrong-OS tree before any docker or export work", async () => {
  const calls = [];
  const docker = (args) => { calls.push(args); return ""; };
  await assert.rejects(startMain({
    argv: ["/Users/m/proj", "--sha", "a".repeat(40)], platform: "darwin", arch: "arm64", env: {}, exists: () => false, isDir: () => true,
    fs: { mkdirSync() {}, writeFileSync() {}, readFileSync: () => "", rmSync() {}, existsSync: () => false },
    home: "/Users/m", vitoRoot: "/root", docker, git: () => "", keyringResolves: () => false, lock: () => () => {}, log: () => {},
  }), /keyring-darwin-arm64.*npm ci/s);
  assert.deepEqual(calls, []);
});
