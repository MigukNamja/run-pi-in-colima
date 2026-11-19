import { test } from "node:test";
import assert from "node:assert/strict";
import { assignPorts, DEFAULT_PORT_BASE, isLocalUpstream, parseEnvText } from "../../src/proxylifecycle/proxylifecycle.mjs";

test("parseEnvText: comments, blanks, quotes, malformed lines", () => {
  const env = parseEnvText("# leading comment\n\nFOO=bar\n  SPACED = spaced value \nQUOTED=\"double val\"\nSQ='single'\nNOEQUALSIGN\n=emptykey\nTAIL=x\n");
  assert.deepEqual(env, { FOO: "bar", SPACED: "spaced value", QUOTED: "double val", SQ: "single", TAIL: "x" });
});

test("isLocalUpstream: local hostname shapes vs remote", () => {
  assert.equal(isLocalUpstream("http://host.docker.internal:8001/v1"), true);
  assert.equal(isLocalUpstream("http://localhost:8000/v1"), true);
  assert.equal(isLocalUpstream("http://127.0.0.1:8000/v1"), true);
  assert.equal(isLocalUpstream("http://10.1.2.3:8000/v1"), true);
  assert.equal(isLocalUpstream("http://192.168.4.9:8000/v1"), true);
  assert.equal(isLocalUpstream("http://172.20.0.5:8000/v1"), true);
  assert.equal(isLocalUpstream("https://api.eu.greenpt.ai/v1"), false);
  assert.equal(isLocalUpstream("http://172.15.0.5:8000/v1"), false);
  assert.equal(isLocalUpstream("http://example.internal:8000/v1"), false);
});

test("assignPorts: alphabetical, sequential from base", () => {
  assert.deepEqual(assignPorts(["kapitsa", "splash", "greenpt"], 9000), { greenpt: 9000, kapitsa: 9001, splash: 9002 });
  assert.deepEqual(assignPorts(["a"], DEFAULT_PORT_BASE), { a: 8081 });
});
