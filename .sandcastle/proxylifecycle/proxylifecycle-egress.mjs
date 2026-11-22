import { readFileSync } from "node:fs";
import { join } from "node:path";

export const EGRESS_ALLOWLIST_PATH = join(import.meta.dirname, "proxylifecycle-egress.json");

export function loadEgressAllowlist(path = EGRESS_ALLOWLIST_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function tcpTest(host, port) {
  return `timeout 5 bash -c 'exec 3<>/dev/tcp/${host}/${port}' >/dev/null 2>&1`;
}

function expandReachable(allow, ports) {
  return allow.reachable.flatMap((e) => (e.ports === "proxy" ? ports : [e.ports]).map((p) => ({ id: `${e.id}:${p}`, test: tcpTest(e.host, p), expect: "reachable" })));
}

function expandBlocked(allow, gateway) {
  return allow.blocked.map((e) => ({
    id: e.id,
    test: e.kind === "dns" ? `getent hosts ${e.host} >/dev/null 2>&1` : tcpTest(e.host === "@gateway@" ? gateway : e.host, e.port),
    expect: "blocked",
  }));
}

export function probeEntries(allow, ports, gateway) {
  return [...expandReachable(allow, ports), ...expandBlocked(allow, gateway)];
}

export function probeScript(entries) {
  return entries.map((e, i) => `if ${e.test}; then echo "${i} reachable"; else echo "${i} blocked"; fi`).join("\n");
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
  for (const r of results) log(egressLine(r));
  return { ok: results.every((r) => r.ok), results };
}
