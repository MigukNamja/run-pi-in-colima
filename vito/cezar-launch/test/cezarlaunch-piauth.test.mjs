import { test } from "node:test";
import assert from "node:assert/strict";
import { piAuthJson, writePiAuth } from "../src/cezarlaunch/cezarlaunch-piauth.mjs";

test("a granted provider key becomes a placeholder entry in pi's auth.json; other grants are left out", () => {
  assert.deepEqual(piAuthJson([{ name: "ANTHROPIC_API_KEY" }, { name: "GH_TOKEN" }]), { anthropic: { type: "api_key", key: "placeholder" } });
});

test("auth.json lands in the data mount's pi-agent directory, owner-only", () => {
  const calls = [];
  const fs = { mkdirSync: (...a) => calls.push(["mkdir", ...a]), writeFileSync: (...a) => calls.push(["write", ...a]) };
  writePiAuth({ home: "/Users/m", grants: [{ name: "ANTHROPIC_API_KEY" }], fs });
  assert.equal(calls[0][1], "/Users/m/.cezar/cockpit/pi-agent");
  assert.equal(calls[1][1], "/Users/m/.cezar/cockpit/pi-agent/auth.json");
  assert.equal(calls[1][3].mode, 0o600);
  assert.ok(!calls[1][2].includes("sk-"));
});

test("with no pi provider granted nothing is written", () => {
  const fs = { mkdirSync: () => assert.fail("mkdir"), writeFileSync: () => assert.fail("write") };
  writePiAuth({ home: "/Users/m", grants: [{ name: "GH_TOKEN" }], fs });
});
