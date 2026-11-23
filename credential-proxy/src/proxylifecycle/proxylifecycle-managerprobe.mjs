import { spawnSync } from "node:child_process";
import { parseProbe, probeEntries, probeScript } from "./proxylifecycle-egress.mjs";
import { GITHUB_PLAIN_PORT, GITHUB_SENTINEL, GITHUB_TLS_PORT } from "./proxylifecycle-github.mjs";
import { MANAGER_STEWARD_PORT, managerAllowlist, managerRunArgs } from "./proxylifecycle-manager.mjs";
import { NETWORK_ALIAS } from "./proxylifecycle-shared.mjs";

const LAYER_SECRET = /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:GH|GITHUB)_[A-Z_]*TOKEN=(?!placeholder)\S+/;
const SECRET_ENV = `env | grep -E '^[A-Za-z_]*(TOKEN|KEY|SECRET|PASSWORD)[A-Za-z_]*=' | grep -v '=${GITHUB_SENTINEL}$'`;

export function manualChecks(ports) {
  const curl = "curl -sS -o /dev/null --max-time 10";
  return [
    { id: "ca-trust", test: `${curl} https://${NETWORK_ALIAS}:${GITHUB_TLS_PORT}/`, expect: "reachable" },
    { id: "steward-http", test: `curl -fsS -o /dev/null --max-time 10 http://${NETWORK_ALIAS}:${MANAGER_STEWARD_PORT}/api/vito/health`, expect: "reachable" },
    { id: "models-http", test: `c=$(${curl} -w '%{http_code}' http://${NETWORK_ALIAS}:${ports[0]}/v1/models) && [ "$c" -ge 200 ] && [ "$c" -lt 500 ] || { echo "http_code=$c" >&2; false; }`, expect: "reachable" },
    { id: "github-http", test: `${curl} http://${NETWORK_ALIAS}:${GITHUB_PLAIN_PORT}/`, expect: "reachable" },
    { id: "proxy-refuses-write", test: `[ "$(${curl} -w '%{http_code}' -X POST http://${NETWORK_ALIAS}:${GITHUB_PLAIN_PORT}/api/v3/repos/x/y/issues)" = 403 ]`, expect: "reachable" },
    { id: "env-holds-no-token", test: `! ${SECRET_ENV} | grep -q .`, expect: "reachable" },
    { id: "no-credential-files", test: "! test -e /home/agent/.config/gh/hosts.yml && ! test -e /home/agent/.git-credentials", expect: "reachable" },
  ];
}

export function managerProbeEntries(ports, gateway) {
  return [...probeEntries(managerAllowlist(), ports, gateway), ...manualChecks(ports)];
}

export function layerCheck(runDocker, image) {
  const history = String(runDocker(["history", "--no-trunc", "--format", "{{.CreatedBy}}", image]));
  const inspect = String(runDocker(["inspect", "--format", "{{json .Config.Env}}", image]));
  const hit = LAYER_SECRET.exec(`${history}\n${inspect}`);
  return { id: "image-holds-no-token", expect: "reachable", got: hit ? "blocked" : "reachable", ok: !hit };
}

export function networkGateway(runDocker, network) {
  const subnet = String(runDocker(["network", "inspect", network, "--format", "{{range .IPAM.Config}}{{.Subnet}}{{end}}"])).trim();
  const m = /^(\d+\.\d+\.\d+)\.\d+\/\d+$/.exec(subnet);
  if (!m) throw new Error(`cannot read the IPv4 subnet of ${network} (got '${subnet}')`);
  return `${m[1]}.1`;
}

export function verdictLine(r) {
  return `${r.ok ? "PASS" : "FAIL"} ${r.id}${r.ok ? "" : ` (expected ${r.expect}, got ${r.got})`}`;
}

export function runManagerProbe({ runDocker, network, image, runId, ports, caFile, forwarderDir, log }) {
  const entries = managerProbeEntries(ports, networkGateway(runDocker, network));
  const args = managerRunArgs({ network, image, runId, caFile, forwarderDir, command: ["bash", "-c", probeScript(entries)] });
  const out = String(runDocker(args));
  const results = [...parseProbe(entries, out), layerCheck(runDocker, image)];
  const detail = out.split("\n").filter((l) => /^\d+ detail /.test(l));
  for (const r of results) {
    log(verdictLine(r));
    const i = entries.findIndex((e) => e.id === r.id);
    if (!r.ok) for (const d of detail.filter((l) => l.startsWith(`${i} detail `))) log(`  ${d.replace(/^\d+ /, "")}`);
  }
  return { ok: results.every((r) => r.ok), results };
}

export function dockerRunner(args) {
  const r = spawnSync("docker", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`docker ${args[0]} failed: ${(r.stderr || r.stdout || "").trim()}`);
  return r.stdout;
}
