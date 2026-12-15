import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { manualChecks, managerProbeEntries, layerCheck, runManagerProbe, verdictLine } from "../../src/proxylifecycle/proxylifecycle-managerprobe.mjs";
import { networkGateway } from "../../src/proxylifecycle/proxylifecycle-docker.mjs";
import { managerAllowlist } from "../../src/proxylifecycle/proxylifecycle-manager.mjs";
import { probeScript } from "../../src/proxylifecycle/proxylifecycle-egress.mjs";

test("#1023 the probe script parses under bash -n", () => {
  const script = probeScript(managerProbeEntries([8081], "172.22.0.1"));
  const r = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("#1023 every allowlist entry has a probe check, reachable ones per port and blocked ones by id", () => {
  const allow = managerAllowlist();
  const ids = managerProbeEntries([8081, 8082], "172.22.0.1").map((e) => e.id);
  assert.ok(ids.includes("steward:4400") && ids.includes("github:8443"));
  assert.ok(ids.includes("models:8081") && ids.includes("models:8082"));
  for (const b of allow.blocked) assert.ok(ids.includes(b.id), `${b.id} is probed`);
  for (const id of ["ca-trust", "steward-http", "models-http", "proxy-refuses-write", "env-holds-no-token", "no-credential-files"]) assert.ok(ids.includes(id), `${id} is probed`);
});

test("#1023 the CA-trust check never disables verification", () => {
  for (const c of manualChecks([8081])) assert.doesNotMatch(c.test, /\s-k\b|--insecure/, c.id);
});

test("#1023 the env check fails on a token and passes on the sentinel", () => {
  const check = manualChecks([8081]).find((c) => c.id === "env-holds-no-token").test;
  const run = (env) => spawnSync("bash", ["-c", check], { env: { PATH: process.env.PATH, ...env } }).status;
  assert.equal(run({}), 0);
  assert.equal(run({ GH_TOKEN: "placeholder-not-a-credential" }), 0);
  assert.notEqual(run({ GH_TOKEN: "ghp_realvalue" }), 0);
});

test("#1023 the layer check flags a baked token and passes a clean image", () => {
  const docker = (history, env) => (a) => (a[0] === "history" ? history : env);
  assert.equal(layerCheck(docker("RUN npm install -g pi", "[\"PATH=/x\"]"), "i").ok, true);
  assert.equal(layerCheck(docker("RUN echo ghp_abcdefghijklmnopqrstuvwx", "[]"), "i").ok, false);
  assert.equal(layerCheck(docker("RUN true", "[\"GH_TOKEN=abc\"]"), "i").ok, false);
});

test("#1023 runManagerProbe runs one container with the manager arguments and prints PASS or FAIL per check", () => {
  const ports = [8081];
  const entries = managerProbeEntries(ports, "172.22.0.1");
  const calls = [];
  const runDocker = (a) => {
    calls.push(a);
    if (a[0] === "network") return "172.22.0.0/16";
    if (a[0] === "run") return [...entries.map((e, i) => `${i} ${i === 0 ? "blocked" : e.expect}`), "0 detail rc=22 curl: (22) The requested URL returned error: 503", "1 detail rc=9 not shown"].join("\n");
    return "";
  };
  const lines = [];
  const res = runManagerProbe({ runDocker, network: "n", image: "img", runId: "r", ports, caFile: "/ca", forwarderDir: "/f", log: (l) => lines.push(l) });
  assert.equal(res.ok, false);
  assert.match(lines[0], /^FAIL steward:4400 \(expected reachable, got blocked\)$/);
  assert.equal(lines[1], "  detail rc=22 curl: (22) The requested URL returned error: 503");
  assert.equal(lines.filter((l) => l.startsWith("PASS")).length, entries.length);
  assert.equal(lines.filter((l) => l.includes("not shown")).length, 0);
  assert.equal(calls.filter((a) => a[0] === "run").length, 1);
  assert.equal(networkGateway(() => "10.1.2.0/24", "n"), "10.1.2.1");
  assert.throws(() => networkGateway(() => "", "n"), /subnet/);
  assert.equal(verdictLine({ ok: true, id: "x" }), "PASS x");
});

test("#982 models-http treats the upstream's 4xx as routed and a 5xx or no answer as a failure, as the smoke probe does", () => {
  const check = manualChecks([8081]).find((e) => e.id === "models-http");
  assert.doesNotMatch(check.test, /curl -f/);
  assert.match(check.test, /-ge 200/);
  assert.match(check.test, /-lt 500/);
});
