import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPORT_SCRIPT, exportArgs, runExport, snapshotSecrets } from "../../src/cezarlaunch/cezarlaunch-export.mjs";
import { workPath } from "../../src/cezarlaunch/cezarlaunch-setup.mjs";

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

test("the host repo's project file reaches the page under the id the cockpit names the project (basename of /work/<repo>)", () => {
  const repo = "/Users/m/run-pi-in-colima";
  const slug = workPath(repo).split("/").at(-1);
  assert.equal(slug, "run-pi-in-colima");
  const out = snapshotSecrets({ home: "/h", readdir: () => [`${slug}.json`, "workspace.json"], readFile: (p) => `body:${p}` });
  assert.deepEqual(Object.keys(out), [`${slug}.json`, "workspace.json"]);
});

test("a failed export names the image, the docker failure and the next step, and never the store it read", () => {
  let message = "";
  try {
    runExport({ tag: "cezar-image:abc123", home: "/h", docker: () => { throw new Error("docker run failed (1)"); }, readdir: () => ["workspace.json"], readFile: () => '{"token":"TOPSECRET"}' });
  } catch (err) {
    message = err.message;
  }
  assert.match(message, /cezar-image:abc123/);
  assert.match(message, /docker run failed \(1\)/);
  assert.match(message, /stale or missing export/);
  assert.match(message, /rerun launch\.sh start/);
  assert.doesNotMatch(message, /TOPSECRET/);
});

test("a multi-line docker failure keeps the refusal to its own two lines", () => {
  let message = "";
  try {
    runExport({ tag: "t:1", home: "/h", docker: () => { throw new Error(`Command failed: docker run -e ${EXPORT_SCRIPT}`); }, readdir: () => ["workspace.json"], readFile: () => "{}" });
  } catch (err) {
    message = err.message;
  }
  assert.match(message, /Command failed: docker run/);
  assert.ok(!message.includes("spawnSync"), "the export script body is the launcher's own, not the failure");
  assert.ok(!message.includes("process.exit(r.status"), "the export script body is not the docker failure");
  assert.equal(message.split("\n").length, 2, "the refusal plus the next step, nothing of the script");
});

test("the export container never mounts the secrets store or a key", () => {
  const joined = exportArgs({ tag: "t", home: "/h" }).join(" ");
  assert.doesNotMatch(joined, /\.cezar\/secrets/);
  assert.doesNotMatch(joined, /--env|--env-file/);
});
