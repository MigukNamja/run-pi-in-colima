import { test } from "node:test";
import assert from "node:assert/strict";
import { runCaptured } from "../../../harness/lib/runcaptured.mjs";
import { egressLine, loadEgressAllowlist, parseProbe, probeEntries, probeScript, REACHABLE_RETRIES, runEgressProbe } from "../../src/proxylifecycle/proxylifecycle-egress.mjs";

const PROBE_BUDGET_FOR_TESTS = 2;

test("#936 the allowlist names exactly llmproxy and every entry carries a real reason", () => {
  const allow = loadEgressAllowlist();
  assert.deepEqual(allow.reachable.map((e) => e.id), ["llmproxy"], "growing the reachable list is a deliberate edit of this pin with a reason");
  assert.deepEqual(allow.blocked.map((e) => e.id), ["internet-ip", "internet-dns", "github", "host-gateway", "gateway-ssh", "gateway-docker", "internet-ipv6"]);
  for (const e of [...allow.reachable, ...allow.blocked]) assert.ok(e.reason.length >= 40, `${e.id}: the reason is data and must say why`);
});

test("#936 reachable entries expand per proxy port and the probe script has one verdict line per entry", () => {
  const entries = probeEntries(loadEgressAllowlist(), [8081, 8082], "172.22.0.1");
  assert.deepEqual(entries.map((e) => e.id).slice(0, 2), ["llmproxy:8081", "llmproxy:8082"]);
  assert.equal(probeScript(entries).split("\n").length, entries.length + 1);
});

test("#936 the retry budget reaches the script a caller injects, and the shipped default is the one production gets", () => {
  const entries = [{ id: "late", test: "true", expect: "reachable" }, { id: "dark", test: "false", expect: "blocked" }];
  assert.ok(probeScript(entries, 3).includes("seq 1 3"), "an injected budget is the budget the reachable line loops over");
  assert.ok(probeScript(entries, 3).includes("seq 1 1"), "a blocked entry still tries once whatever the reachable budget is");
  assert.ok(probeScript(entries).includes(`seq 1 ${REACHABLE_RETRIES}`), "with no budget injected the script carries the shipped production ceiling");
  assert.throws(() => probeScript(entries, 0), /whole number of times at least once/);
  assert.throws(() => probeScript(entries, 2.5), /whole number of times at least once/);
});

test("#936 a blocked destination that connects fails closed and a missing verdict is unknown", () => {
  const entries = probeEntries(loadEgressAllowlist(), [8081], "172.22.0.1");
  const out = entries.map((_, i) => `${i} ${i === 0 ? "reachable" : "blocked"}`).slice(0, -1).concat(["2 reachable"]).join("\n");
  const results = parseProbe(entries, out);
  assert.equal(results[0].ok, true);
  assert.equal(results[2].ok, false);
  assert.equal(results.at(-1).got, "unknown");
  assert.equal(egressLine(results[2]), "AFK egress: internet-dns reachable (expected blocked)");
});

test("#936 runEgressProbe runs on the run network and logs one line per host", () => {
  const entries = probeEntries(loadEgressAllowlist(), [8081], "172.22.0.1");
  const calls = [];
  const lines = [];
  const runDocker = (args) => { calls.push(args); return entries.map((e, i) => `${i} ${e.expect}`).join("\n"); };
  const res = runEgressProbe({ runDocker, network: "net-x", image: "img", ports: [8081], gateway: "172.22.0.1", log: (l) => lines.push(l) });
  assert.equal(res.ok, true);
  assert.deepEqual(calls[0].slice(0, 4), ["run", "--rm", "--network", "net-x"]);
  assert.equal(lines.length, entries.length);
  assert.equal(lines[0], "AFK egress: llmproxy:8081 reachable");
});

test("#936 a blocked verdict carries its rc and first stderr line so a refused launch names the cause", async () => {
  const entries = [{ id: "dead", test: "bash -c 'exec 3<>/dev/tcp/127.0.0.1/1'", expect: "reachable" }];
  const out = (await runCaptured("bash", ["-c", probeScript(entries, PROBE_BUDGET_FOR_TESTS)])).stdout;
  assert.match(out, /^0 blocked$/m);
  assert.match(out, /^0 detail rc=1 /m);
  assert.match(out, /^env uid=/m);
  const lines = [];
  runEgressProbe({ runDocker: () => out, network: "n", image: "i", ports: [1], gateway: "10.0.0.1", log: (l) => lines.push(l), allow: { reachable: [{ id: "x", host: "127.0.0.1", ports: 1, reason: "r" }], blocked: [] }, reachableRetries: PROBE_BUDGET_FOR_TESTS });
  assert.ok(lines.some((l) => /^AFK egress: env uid=/.test(l)));
  assert.ok(lines.some((l) => /^AFK egress:   detail rc=1 /.test(l)));
});

function runProbeScript(spawn, entries) {
  const script = probeScript(entries);
  assert.ok(script.includes("seq 1 " + String(REACHABLE_RETRIES)), "the reachable entry retries the budget the probe declares, so a late listener is answered");
  return new Promise((res) => {
    const p = spawn("bash", ["-c", script]);
    let o = "";
    p.stdout.on("data", (d) => (o += d));
    p.on("close", () => res(o));
  });
}

test("#936 a reachable entry retries until a late listener answers and a blocked entry never retries", async () => {
  const { spawn } = await import("node:child_process");
  const { createServer } = await import("node:net");
  const srv = createServer((c) => c.end());
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  srv.close();
  const late = createServer((c) => c.end());
  late.listen(port, "127.0.0.1");
  const entries = [
    { id: "late", test: `bash -c 'exec 3<>/dev/tcp/127.0.0.1/${port}'`, expect: "reachable" },
    { id: "never", test: "bash -c 'exec 3<>/dev/tcp/127.0.0.1/1'", expect: "blocked" },
  ];
  const r = await runProbeScript(spawn, entries);
  late.close();
  assert.match(r, /^0 reachable$/m);
  assert.match(r, /^1 blocked$/m);
});
