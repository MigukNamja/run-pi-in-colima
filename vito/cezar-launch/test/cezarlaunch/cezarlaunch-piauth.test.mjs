import { test } from "node:test";
import assert from "node:assert/strict";
import { piAuthJson, writePiAuth } from "../../src/cezarlaunch/cezarlaunch-piauth.mjs";

test("a granted provider key becomes a placeholder entry in pi's auth.json; other grants are left out", () => {
  assert.deepEqual(piAuthJson([{ name: "ANTHROPIC_API_KEY" }, { name: "GH_TOKEN" }]), { anthropic: { type: "api_key", key: "placeholder" } });
});

test("auth.json lands in the data mount's pi-agent directory, owner-only", () => {
  const calls = [];
  const fs = { mkdirSync: (dir, options) => calls.push(["mkdir", dir, options]), writeFileSync: (file, data, options) => calls.push(["write", file, data, options]) };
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

import { ghHostsYml, writeGhConfig } from "../../src/cezarlaunch/cezarlaunch-piauth.mjs";

const ghGrant = { name: "GH_RO", hosts: ["api.github.com"], scheme: "Bearer" };

test("a grant bound to api.github.com yields a placeholder hosts.yml with no token-valid content", () => {
  const yml = ghHostsYml([ghGrant]);
  assert.match(yml, /oauth_token: placeholder/);
  assert.ok(!/ghp_|github_pat_|gho_/.test(yml));
});

test("no api.github.com binding, no gh config", () => {
  assert.equal(ghHostsYml([{ name: "X", hosts: ["github.com"] }]), null);
  const fs = { mkdirSync: () => assert.fail("mkdir"), writeFileSync: () => assert.fail("write") };
  writeGhConfig({ home: "/Users/m", grants: [{ name: "X", hosts: ["example.com"] }], fs });
});

test("hosts.yml lands in the data mount's gh directory, owner-only", () => {
  const calls = [];
  const fs = { mkdirSync: (dir, options) => calls.push(["mkdir", dir, options]), writeFileSync: (file, data, options) => calls.push(["write", file, data, options]) };
  writeGhConfig({ home: "/Users/m", grants: [ghGrant], fs });
  assert.equal(calls[0][1], "/Users/m/.cezar/cockpit/gh");
  assert.equal(calls[1][1], "/Users/m/.cezar/cockpit/gh/hosts.yml");
  assert.equal(calls[1][3].mode, 0o600);
});

test("a basic grant on both GitHub hosts is not enough: no config, and a notice says why", () => {
  const notes = [];
  const fs = { mkdirSync: () => assert.fail("mkdir"), writeFileSync: () => assert.fail("write") };
  writeGhConfig({ home: "/Users/m", grants: [{ name: "GH_TOKEN", hosts: ["api.github.com", "github.com"], scheme: "Basic" }], fs, notify: (m) => notes.push(m) });
  assert.equal(notes.length, 1);
  assert.match(notes[0], /api\.github\.com/);
});

test("greenpt, tensorx and splash grants each become a placeholder-only provider entry", () => {
  const auth = piAuthJson([{ name: "GREENPT_API_KEY" }, { name: "TENSORX_API_KEY" }, { name: "SPLASH_API_KEY" }]);
  assert.deepEqual(auth, { greenpt: { type: "api_key", key: "placeholder" }, tensorx: { type: "api_key", key: "placeholder" }, "splash-m5nano": { type: "api_key", key: "placeholder" } });
});
