import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  HANDOFF_CHANNELS,
  KEY_BACKEND_REQUIRED,
  NETWORK_ALIAS,
  PROXY_LABEL,
  REFUSED_HANDOFF_CHANNELS,
  SECRET_SOURCE,
} from "../../src/vitoproxy/vitoproxy-shared.mjs";

const SRC = new URL("../../src/vitoproxy/", import.meta.url).pathname;

test("the Vito proxy vocabulary cannot collide with the AFK and TUI sidecars", () => {
  assert.notEqual(NETWORK_ALIAS, "llmproxy");
  assert.notEqual(PROXY_LABEL, "runpi.credproxy");
  assert.ok(!NETWORK_ALIAS.startsWith("rpi-proxy"));
});

test("secrets come from the Cezar store and the key must live in the keychain", () => {
  assert.equal(SECRET_SOURCE, "cezar");
  assert.equal(KEY_BACKEND_REQUIRED, "keychain");
});

test("values never travel by env or argv", () => {
  assert.deepEqual([...HANDOFF_CHANNELS], ["stdin", "tmpfs-0600"]);
  assert.deepEqual([...REFUSED_HANDOFF_CHANNELS], ["env", "argv"]);
  assert.equal(HANDOFF_CHANNELS.filter((c) => REFUSED_HANDOFF_CHANNELS.includes(c)).length, 0);
});

test("no Vito proxy source names the AFK and TUI secrets store", () => {
  for (const file of readdirSync(SRC)) {
    const text = readFileSync(join(SRC, file), "utf8");
    assert.ok(!text.includes("sandcastle-secrets"), `${file} reads the AFK and TUI store`);
    assert.ok(!text.includes("allow-file-key"), `${file} would accept a file-backed data key`);
  }
});
