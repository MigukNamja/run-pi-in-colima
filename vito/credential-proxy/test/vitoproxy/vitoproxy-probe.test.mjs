import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CANARY, PROBE_CHECKS, PROXY_COMMAND, dockerAvailable, main } from "../../probe/vitoproxy-probe.mjs";
import { CLIENT_SCRIPT, DIRECT_SCRIPT, UPSTREAM_SCRIPT, digest } from "../../probe/vitoproxy-probe-scripts.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("without VITO_PROBE=1 the probe skips and touches nothing", async () => {
  const lines = [];
  const real = console.log;
  const restore = () => { console.log = real; };
  console.log = (l) => lines.push(l);
  await Promise.resolve().then(() => main({})).finally(restore);
  assert.match(lines[0], /^SKIP .*VITO_PROBE=1/);
});

test("docker availability is judged by the server version call", () => {
  assert.equal(dockerAvailable(() => "27.0"), true);
  assert.equal(dockerAvailable(() => { throw new Error("no daemon"); }), false);
});

test("every check id the issue asks for is reported by the probe source", () => {
  const src = read("../../probe/vitoproxy-probe.mjs");
  for (const id of PROBE_CHECKS) assert.ok(src.includes(`check("${id}"`), id);
  assert.equal(PROBE_CHECKS.length, 7);
});

test("the upstream-trust override is the probe's command, absent from the lifecycle and server", () => {
  assert.match(PROXY_COMMAND.join(" "), /NODE_EXTRA_CA_CERTS=\/ca\/ca\.crt/);
  for (const f of ["vitoproxy-lifecycle.mjs", "vitoproxy-server.mjs", "vitoproxy-forward.mjs", "vitoproxy-main.mjs"]) {
    assert.ok(!read(`../../src/vitoproxy/${f}`).includes("NODE_EXTRA_CA_CERTS=/ca"), f);
  }
});

test("the scripts parse, carry no secret value and the upstream answers with a digest only", () => {
  for (const s of [CLIENT_SCRIPT, DIRECT_SCRIPT, UPSTREAM_SCRIPT]) {
    assert.doesNotThrow(() => new Function(s));
    assert.ok(!s.includes(CANARY));
  }
  assert.match(UPSTREAM_SCRIPT, /createHash\("sha256"\)/);
  assert.equal(digest("Bearer x").length, 64);
});
