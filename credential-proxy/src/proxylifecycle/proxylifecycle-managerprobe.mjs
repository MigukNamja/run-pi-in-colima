import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { parseProbe, probeEntries, probeScript } from "./proxylifecycle-egress.mjs";
import { GITHUB_PLAIN_PORT, GITHUB_SENTINEL, GITHUB_TLS_PORT } from "./proxylifecycle-github.mjs";
import { MANAGER_STEWARD_PORT, managerAllowlist, managerRunArgs } from "./proxylifecycle-manager.mjs";
import { NETWORK_ALIAS } from "./proxylifecycle-shared.mjs";

const LAYER_SECRET = /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:GH|GITHUB)_[A-Z_]*TOKEN=(?!placeholder)\S+/;
const SECRET_ENV = `env | grep -E '^[A-Za-z_]*(TOKEN|KEY|SECRET|PASSWORD)[A-Za-z_]*=' | grep -v '=${GITHUB_SENTINEL}$'`;

export function manualChecks(ports) {
  assert(Array.isArray(ports) && ports.length > 0, `the manual checks need at least one provider port to probe (got ${JSON.stringify(ports)})`);
  const curl = "curl -sS -o /dev/null --max-time 10";
  const checks = [
    { id: "ca-trust", test: `${curl} https://${NETWORK_ALIAS}:${GITHUB_TLS_PORT}/`, expect: "reachable" },
    { id: "steward-http", test: `curl -fsS -o /dev/null --max-time 10 http://${NETWORK_ALIAS}:${MANAGER_STEWARD_PORT}/api/vito/health`, expect: "reachable" },
    { id: "models-http", test: `c=$(${curl} -w '%{http_code}' http://${NETWORK_ALIAS}:${ports[0]}/v1/models) && [ "$c" -ge 200 ] && [ "$c" -lt 500 ] || { echo "http_code=$c" >&2; false; }`, expect: "reachable" },
    { id: "github-http", test: `${curl} http://${NETWORK_ALIAS}:${GITHUB_PLAIN_PORT}/`, expect: "reachable" },
    { id: "proxy-refuses-write", test: `[ "$(${curl} -w '%{http_code}' -X POST http://${NETWORK_ALIAS}:${GITHUB_PLAIN_PORT}/api/v3/repos/x/y/issues)" = 403 ]`, expect: "reachable" },
    { id: "env-holds-no-token", test: `! ${SECRET_ENV} | grep -q .`, expect: "reachable" },
    { id: "no-credential-files", test: "! test -e /home/agent/.config/gh/hosts.yml && ! test -e /home/agent/.git-credentials", expect: "reachable" },
  ];
  assert(checks.every((c) => c.id.length > 0 && c.expect === "reachable"), "every manual check names an id and expects reachability");
  return checks;
}

export function managerProbeEntries(ports, gateway) {
  assert(typeof gateway === "string" && gateway.length > 0, `the probe entries need a network gateway address (got ${JSON.stringify(gateway)})`);
  const manual = manualChecks(ports);
  const entries = [...probeEntries(managerAllowlist(), ports, gateway), ...manual];
  assert(manual.every((c) => entries.some((e) => e.id === c.id)), "the manual checks ride along in the probe entries");
  return entries;
}

export function layerCheck(runDocker, image) {
  assert(typeof runDocker === "function" && typeof image === "string" && image.length > 0, `the layer check needs a docker runner and a real image (got a runner of ${typeof runDocker} and image ${JSON.stringify(image)})`);
  const history = String(runDocker(["history", "--no-trunc", "--format", "{{.CreatedBy}}", image]));
  const inspect = String(runDocker(["inspect", "--format", "{{json .Config.Env}}", image]));
  const hit = LAYER_SECRET.exec(`${history}\n${inspect}`);
  const result = { id: "image-holds-no-token", expect: "reachable", got: hit ? "blocked" : "reachable", ok: !hit };
  assert(result.ok === (result.got === "reachable"), "the layer verdict matches what the layer scan found");
  return result;
}

export function networkGateway(runDocker, network) {
  assert(typeof runDocker === "function" && typeof network === "string" && network.length > 0, `the gateway lookup needs a docker runner and a named network (got a runner of ${typeof runDocker} and network ${JSON.stringify(network)})`);
  const subnet = String(runDocker(["network", "inspect", network, "--format", "{{range .IPAM.Config}}{{.Subnet}}{{end}}"])).trim();
  const m = /^(\d+\.\d+\.\d+)\.\d+\/\d+$/.exec(subnet);
  if (!m) throw new Error(`cannot read the IPv4 subnet of ${network} (got '${subnet}')`);
  const gateway = `${m[1]}.1`;
  assert(gateway.startsWith(`${m[1]}.`), `the gateway sits on the inspected subnet (subnet ${JSON.stringify(subnet)} yielded gateway ${JSON.stringify(gateway)})`);
  assert(gateway.endsWith(".1"), "the gateway is the subnet's .1 host");
  return gateway;
}

export function verdictLine(r) {
  assert(r && typeof r.id === "string" && r.id.length > 0, `the verdict line names the probe it judged (got ${JSON.stringify(r?.id)})`);
  const line = `${r.ok ? "PASS" : "FAIL"} ${r.id}${r.ok ? "" : ` (expected ${r.expect}, got ${r.got})`}`;
  assert(line.startsWith("PASS ") || line.startsWith("FAIL "), "every verdict line opens with its PASS or FAIL verdict");
  return line;
}

export function runManagerProbe({ runDocker, network, image, runId, ports, caFile, forwarderDir, log }) {
  assert(typeof runDocker === "function" && typeof log === "function", "the manager probe needs a docker runner and a log sink");
  assert(Array.isArray(ports) && ports.length > 0 && typeof network === "string" && network.length > 0, `the manager probe needs provider ports and a named network (got ${JSON.stringify(ports)} on network ${JSON.stringify(network)})`);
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
  assert(results.every((r) => typeof r.id === "string" && r.id.length > 0), "every probe result names the probe it judged");
  return { ok: results.every((r) => r.ok), results };
}

export function dockerRunner(args) {
  assert(Array.isArray(args) && args.length > 0 && typeof args[0] === "string" && args[0].length > 0, `the docker runner is invoked with a real docker subcommand (got ${JSON.stringify(args)})`);
  const r = spawnSync("docker", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`docker ${args[0]} failed: ${(r.stderr || r.stdout || "").trim()}`);
  const stdout = r.stdout;
  assert(typeof stdout === "string", "a successful docker call yields its stdout as a string");
  return stdout;
}
