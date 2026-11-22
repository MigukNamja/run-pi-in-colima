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
  return structuredClone(EGRESS_ALLOWLIST);
}

function tcpTest(host, port) {
  return `timeout 5 bash -c 'exec 3<>/dev/tcp/${host}/${port}'`;
}

function expandReachable(allow, ports) {
  return allow.reachable.flatMap((e) => (e.ports === "proxy" ? ports : [e.ports]).map((p) => ({ id: `${e.id}:${p}`, test: tcpTest(e.host, p), expect: "reachable" })));
}

function expandBlocked(allow, gateway) {
  return allow.blocked.map((e) => ({
    id: e.id,
    test: e.kind === "dns" ? `getent hosts ${e.host}` : tcpTest(e.host === "@gateway@" ? gateway : e.host, e.port),
    expect: "blocked",
  }));
}

export function probeEntries(allow, ports, gateway) {
  return [...expandReachable(allow, ports), ...expandBlocked(allow, gateway)];
}

const PROBE_ENV = 'echo "env uid=$(id -u) tools=$(command -v timeout bash | tr \'\\n\' \' \') llmproxy=$(getent hosts llmproxy | head -n 1) resolv=$(grep -m1 nameserver /etc/resolv.conf)"';

function probeLine(e, i) {
  const tries = e.expect === "reachable" ? 120 : 1;
  return `rc=1; for t in $(seq 1 ${tries}); do out=$(${e.test} 2>&1 >/dev/null); rc=$?; [ $rc -eq 0 ] && break; [ $t -lt ${tries} ] && sleep 0.5; done; if [ $rc -eq 0 ]; then echo "${i} reachable"; else echo "${i} blocked"; echo "${i} detail rc=$rc $(echo "$out" | head -n 1)"; fi`;
}

export function probeScript(entries) {
  return [PROBE_ENV, ...entries.map(probeLine)].join("\n");
}

export function parseProbe(entries, out) {
  const seen = new Map(String(out).split("\n").map((l) => l.trim().split(" ")).filter((p) => p.length === 2).map(([i, v]) => [Number(i), v]));
  return entries.map((e, i) => {
    const got = seen.get(i) ?? "unknown";
    return { id: e.id, expect: e.expect, got, ok: got === e.expect };
  });
}

export function egressLine(r) {
  return `AFK egress: ${r.id} ${r.got}${r.ok ? "" : ` (expected ${r.expect})`}`;
}

export function runEgressProbe({ runDocker, network, image, ports, log, gateway, allow = loadEgressAllowlist() }) {
  const entries = probeEntries(allow, ports, gateway);
  const out = runDocker(["run", "--rm", "--network", network, "--entrypoint", "bash", image, "-c", probeScript(entries)]);
  const results = parseProbe(entries, out);
  const detail = String(out).split("\n").filter((l) => /^env |^\d+ detail /.test(l));
  for (const l of detail.filter((d) => d.startsWith("env "))) log(`AFK egress: ${l}`);
  for (const r of results) {
    log(egressLine(r));
    if (!r.ok) for (const d of detail.filter((l) => l.startsWith(`${entries.indexOf(entries.find((x) => x.id === r.id))} detail `))) log(`AFK egress:   ${d.replace(/^\d+ /, "")}`);
  }
  return { ok: results.every((r) => r.ok), results };
}
