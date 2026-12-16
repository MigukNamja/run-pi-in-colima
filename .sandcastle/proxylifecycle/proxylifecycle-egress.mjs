import assert from "node:assert";

import { ProxyConfigError } from "./proxylifecycle-shared.mjs";

const EGRESS_ALLOWLIST = {
  "version": 1,
  "note": "What the AFK sandbox may reach on its internal run network (#936), and the destinations the session-start probe proves it cannot. proxylifecycle-egress.test.mjs fails when either list grows without a reason.",
  "reachable": [
    {
      "id": "llmproxy",
      "host": "llmproxy",
      "ports": "proxy",
      "reason": "the credential proxy sidecar is the one peer on the internal run network; every model provider is reached only through it, so no key and no direct dial lives in the sandbox"
    }
  ],
  "blocked": [
    { "id": "internet-ip", "kind": "tcp", "host": "1.1.1.1", "port": 443, "reason": "a literal public IP proves the internal network has no default route" },
    { "id": "internet-dns", "kind": "dns", "host": "example.com", "reason": "an external name must not resolve, so DNS is no exfiltration channel" },
    { "id": "github", "kind": "tcp", "host": "140.82.112.3", "port": 443, "reason": "the sandbox is read-nothing toward GitHub since #937; landing and issue writes stay host-side" },
    { "id": "host-gateway", "kind": "tcp", "host": "host.docker.internal", "port": 80, "reason": "host-local services are reached by the sidecar only, never by agent turns" },
    { "id": "gateway-ssh", "kind": "tcp", "host": "@gateway@", "port": 22, "reason": "the address .1 of the run subnet is where an ordinary Docker network puts its host-side gateway, which answered on 22 (the colima VM sshd) until the network was created isolated; on the isolated network .1 is the sidecar, and neither may expose a shell" },
    { "id": "gateway-docker", "kind": "tcp", "host": "@gateway@", "port": 2375, "reason": "a Docker API on the .1 address of the run subnet would hand an agent turn the host containers, so the probe keeps proving that nothing answers on 2375 there" },
    { "id": "internet-ipv6", "kind": "tcp", "host": "2606:4700:4700::1111", "port": 443, "reason": "the IPv6 path must be shut as well as IPv4" }
  ]
};

export function loadEgressAllowlist() {
  const copy = structuredClone(EGRESS_ALLOWLIST);
  assert(copy.reachable !== EGRESS_ALLOWLIST.reachable && copy.blocked !== EGRESS_ALLOWLIST.blocked, `a caller cannot mutate the shipped allowlist through the copy (reachable shares ${copy.reachable === EGRESS_ALLOWLIST.reachable}, blocked shares ${copy.blocked === EGRESS_ALLOWLIST.blocked})`);
  assert([...copy.reachable, ...copy.blocked].every((e) => e.reason.length > 0), "every allowlist entry carries a reason");
  return copy;
}

function tcpTest(host, port) {
  assert(typeof host === "string" && host.length > 0 && !/[\s'"<>|;&]/.test(host), `a dial target host carries no shell metacharacters (got ${JSON.stringify(host)})`);
  assert(Number.isInteger(port) && port > 0 && port < 65536, `a dial target port is a real TCP port (got ${JSON.stringify(port)} for host ${JSON.stringify(host)})`);
  const test = `timeout 5 bash -c 'exec 3<>/dev/tcp/${host}/${port}'`;
  assert(test.includes(`/${port}'`), `the dial script aims at the host and port it was given (${JSON.stringify(host)}:${port}, script ${JSON.stringify(test)})`);
  return test;
}

function expandReachable(allow, ports) {
  assert(Array.isArray(ports) && ports.every((p) => Number.isInteger(p) && p > 0 && p < 65536), `the reachable expansion is given real proxy ports (got ${JSON.stringify(ports)})`);
  const entries = allow.reachable.flatMap((e) => (e.ports === "proxy" ? ports : [e.ports]).map((p) => ({ id: `${e.id}:${p}`, test: tcpTest(e.host, p), expect: "reachable" })));
  assert(entries.every((e) => e.expect === "reachable" && e.id.length > 0), "every reachable probe is named and expects to be reachable");
  return entries;
}

function expandBlocked(allow, gateway) {
  assert(typeof gateway === "string" && gateway.length > 0, `the gateway probes are aimed at a real run-network address (got ${JSON.stringify(gateway)})`);
  const entries = allow.blocked.map((e) => ({
    id: e.id,
    test: e.kind === "dns" ? `getent hosts ${e.host}` : tcpTest(e.host === "@gateway@" ? gateway : e.host, e.port),
    expect: "blocked",
  }));
  assert(entries.every((e) => e.expect === "blocked"), "every blocked probe expects to stay blocked");
  assert(entries.every((e) => !e.test.includes("@gateway@")), "no probe script keeps an unsubstituted gateway placeholder");
  return entries;
}

export function probeEntries(allow, ports, gateway) {
  assert(Array.isArray(allow.reachable) && Array.isArray(allow.blocked), `the probe plan is given both halves of the allowlist (got reachable ${typeof allow?.reachable} and blocked ${typeof allow?.blocked})`);
  const entries = [...expandReachable(allow, ports), ...expandBlocked(allow, gateway)];
  assert(new Set(entries.map((e) => e.id)).size === entries.length, "no two probes share an id");
  assert(entries.every((e) => e.expect === "reachable" || e.expect === "blocked"), "every probe expects one of the two verdicts parseProbe can judge");
  return entries;
}

const PROBE_ENV = 'echo "env uid=$(id -u) tools=$(command -v timeout bash | tr \'\\n\' \' \') llmproxy=$(getent hosts llmproxy | head -n 1) resolv=$(grep -m1 nameserver /etc/resolv.conf)"';

export const REACHABLE_RETRIES = 120;

function probeLine(e, i, reachableRetries) {
  assert(Number.isInteger(i) && i >= 0, `a probe verdict line is numbered from zero (entry ${JSON.stringify(e.id)} got index ${JSON.stringify(i)})`);
  assert(typeof e.test === "string" && e.test.length > 0, `a probe entry carries the command it runs (entry ${JSON.stringify(e.id)} got ${JSON.stringify(e.test)})`);
  const tries = e.expect === "reachable" ? reachableRetries : 1;
  const line = `rc=1; for t in $(seq 1 ${tries}); do out=$(${e.test} 2>&1 >/dev/null); rc=$?; [ $rc -eq 0 ] && break; [ $t -lt ${tries} ] && sleep 0.5; done; if [ $rc -eq 0 ]; then echo "${i} reachable"; else echo "${i} blocked"; echo "${i} detail rc=$rc $(echo "$out" | head -n 1)"; fi`;
  assert(line.includes(`echo "${i} reachable"`) && line.includes(e.test), `the verdict line runs its entry and reports its own index (index ${i}, script ${JSON.stringify(line)})`);
  return line;
}

export function probeScript(entries, reachableRetries = REACHABLE_RETRIES) {
  assert(Number.isInteger(reachableRetries) && reachableRetries >= 1, `the reachable retry budget is ${JSON.stringify(reachableRetries)}, and a probe retries a whole number of times at least once — a caller that wants no waiting passes 1`);
  const script = [PROBE_ENV, ...entries.map((e, i) => probeLine(e, i, reachableRetries))].join("\n");
  assert(script.startsWith(PROBE_ENV), `the probe script opens with the environment probe (opens with ${JSON.stringify(script.slice(0, PROBE_ENV.length))})`);
  assert(script.split("\n").length === entries.length + 1, "the probe script carries one verdict line per entry");
  return script;
}

export function parseProbe(entries, out) {
  const seen = new Map(String(out).split("\n").map((l) => l.trim().split(" ")).filter((p) => p.length === 2).map(([i, v]) => [Number(i), v]));
  const results = entries.map((e, i) => {
    const got = seen.get(i) ?? "unknown";
    return { id: e.id, expect: e.expect, got, ok: got === e.expect };
  });
  assert(results.every((r, i) => r.id === entries[i].id && r.expect === entries[i].expect), `each verdict keeps the id and expectation of the entry it answers (parsed ${JSON.stringify(results.map((r) => [r.id, r.expect]))} against ${JSON.stringify(entries.map((e) => [e.id, e.expect]))})`);
  assert(results.every((r) => r.ok === (r.got === r.expect)), "a verdict passes exactly when its observation matches its expectation");
  return results;
}

export function probeInContainer({ runDocker, network, image, script }) {
  assert(typeof runDocker === "function", `the probe script runs through a docker runner function (got ${typeof runDocker})`);
  assert(network.length > 0 && image.length > 0, `the probe runs in a named network from a named image (got network ${JSON.stringify(network)} and image ${JSON.stringify(image)})`);
  assert(script.length > 0, `the probe runs a named script (got ${JSON.stringify(script.slice(0, 40))})`);
  return String(runDocker(["run", "--rm", "--network", network, "--entrypoint", "bash", image, "-c", script]));
}

export async function refuseFailedProof(verdict, teardown, message) {
  assert(typeof teardown === "function", `a failed proof tears the run down, and the caller hands it a teardown function (got ${typeof teardown})`);
  assert(verdict !== null && typeof verdict === "object", `a proof verdict is an object the proof returned (got ${typeof verdict})`);
  if (verdict.ok) return;
  assert(typeof message === "string" && message.length > 0, `a failed proof refuses with a named reason (got ${JSON.stringify(message)})`);
  await teardown();
  throw new ProxyConfigError(message);
}

export function egressLine(r) {
  assert(typeof r.id === "string" && r.id.length > 0, `a verdict line names the probe it reports (got ${JSON.stringify(r.id)})`);
  const line = `AFK egress: ${r.id} ${r.got}${r.ok ? "" : ` (expected ${r.expect})`}`;
  assert(line.includes(r.id) && line.includes(String(r.got)), `the verdict line carries the probe id and its observation (id ${JSON.stringify(r.id)}, observation ${JSON.stringify(r.got)}, rendered '${line}')`);
  assert(r.ok || line.includes(String(r.expect)), `a failed verdict names what was expected (expected ${JSON.stringify(r.expect)}, observed ${JSON.stringify(r.got)}, rendered '${line}')`);
  return line;
}

export function runEgressProbe({ runDocker, network, image, ports, log, gateway, allow = loadEgressAllowlist(), reachableRetries = REACHABLE_RETRIES }) {
  assert(typeof log === "function", "the probe reports every verdict through a log function");
  const entries = probeEntries(allow, ports, gateway);
  const out = probeInContainer({ runDocker, network, image, script: probeScript(entries, reachableRetries) });
  const results = parseProbe(entries, out);
  const detail = String(out).split("\n").filter((l) => /^env |^\d+ detail /.test(l));
  for (const l of detail.filter((d) => d.startsWith("env "))) log(`AFK egress: ${l}`);
  for (const r of results) {
    log(egressLine(r));
    if (!r.ok) for (const d of detail.filter((l) => l.startsWith(`${entries.indexOf(entries.find((x) => x.id === r.id))} detail `))) log(`AFK egress:   ${d.replace(/^\d+ /, "")}`);
  }
  assert(results.every((r, i) => r.id === entries[i].id), `the probe reports the entries in the order it ran them (reported ${JSON.stringify(results.map((r) => r.id))} against ${JSON.stringify(entries.map((e) => e.id))})`);
  return { ok: results.every((r) => r.ok), results };
}
