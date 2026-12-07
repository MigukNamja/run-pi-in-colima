import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultRunDir } from "../src/vitoproxy/vitoproxy-ca.mjs";
import { mintLeaf } from "../src/vitoproxy/vitoproxy-leaf.mjs";
import { LOG_FILE } from "../src/vitoproxy/vitoproxy-server.mjs";
import { names } from "../src/vitoproxy/vitoproxy-lifecycle.mjs";
import { parseGrants } from "../src/vitoproxy/vitoproxy-policy.mjs";
import { withProxyCa } from "../src/vitoproxy/vitoproxy-run.mjs";
import { CLIENT_SCRIPT, DIRECT_SCRIPT, UNBOUND_HOST, UPSTREAM_HOST, UPSTREAM_SCRIPT, digest } from "./vitoproxy-probe-scripts.mjs";

export const CANARY = "probe-canary-value";
export const PROBE_CHECKS = Object.freeze([
  "connect-chains-to-run-ca", "secret-injected-at-upstream", "unbound-host-refused", "no-direct-internet",
  "ca-key-absent-from-sandbox", "canary-absent-from-inspect-and-logs", "egress-log-records-no-value",
]);
export const PROXY_COMMAND = ["sh", "-c", "NODE_EXTRA_CA_CERTS=/ca/ca.crt exec node src/vitoproxy/vitoproxy-main.mjs"];

export function dockerAvailable(docker) {
  try {
    docker(["version", "--format", "{{.Server.Version}}"]);
    return true;
  } catch {
    return false;
  }
}

export const cliDocker = (args, opts = {}) => execFileSync("docker", args, { encoding: "utf8", input: opts.input, stdio: ["pipe", "pipe", "pipe"] });

const json = (text) => JSON.parse(text.trim().split("\n").at(-1));

function startUpstream({ docker, ca, image, upNet, work, container }) {
  const leaf = mintLeaf({ host: UPSTREAM_HOST, caCert: join(ca.proxyDir, "ca.crt"), caKey: join(ca.proxyDir, "ca.key") });
  mkdirSync(join(work, "leaf"));
  writeFileSync(join(work, "leaf", "leaf.key"), leaf.key);
  writeFileSync(join(work, "leaf", "leaf.crt"), leaf.cert);
  docker(["run", "-d", "--name", container, "--network", upNet, "--network-alias", UPSTREAM_HOST, "-v", `${join(work, "leaf")}:/leaf:ro`, "--entrypoint", "node", image, "-e", UPSTREAM_SCRIPT]);
}

const sandbox = (docker, h, image, args) =>
  docker(["run", "--rm", "--network", h.network, ...Object.entries(h.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]), "-v", h.sandboxMount, "--entrypoint", "node", image, ...args]);

function inspectOut(docker, container) {
  return [docker(["inspect", container, "--format", "{{json .Config.Env}} {{json .Config.Cmd}}"]), docker(["logs", container]), docker(["top", container])].join("\n");
}

export async function runProbe({ docker = cliDocker, image, logDir, work }) {
  const results = [];
  const check = (id, ok) => results.push([id, Boolean(ok)]);
  const runId = `probe${Date.now()}`;
  const upNet = `vito-probe-up-${runId}`;
  const upstream = `vito-probe-upstream-${runId}`;
  const grants = parseGrants([{ name: "CANARY_TOKEN", value: CANARY, hosts: [UPSTREAM_HOST], header: "authorization", scheme: "Bearer" }]);
  docker(["network", "create", upNet]);
  try {
    await withProxyCa({ docker, runId, image, command: PROXY_COMMAND, logDir, grants }, async (h) => {
      docker(["network", "connect", upNet, names(runId).container]);
      startUpstream({ docker, ca: h.ca, image, upNet, work, container: upstream });
      await new Promise((r) => setTimeout(r, 2500));
      const client = (authority, header = "") => json(sandbox(docker, h, image, ["-e", CLIENT_SCRIPT, authority, header]));
      const hit = client(`${UPSTREAM_HOST}:443`, "Bearer PLACEHOLDER");
      check("connect-chains-to-run-ca", hit.connect === 200 && !hit.error);
      check("secret-injected-at-upstream", hit.status === 200 && hit.body === digest(`Bearer ${CANARY}`));
      check("unbound-host-refused", client(`${UNBOUND_HOST}:443`).connect === 403);
      check("no-direct-internet", sandbox(docker, h, image, ["-e", DIRECT_SCRIPT]).trim() === "blocked");
      check("ca-key-absent-from-sandbox", sandbox(docker, h, image, ["-e", "console.log(require('fs').readdirSync('/ca').join(','))"]).trim() === "ca.crt");
      const seen = inspectOut(docker, names(runId).container) + JSON.stringify(h.env);
      const log = readFileSync(join(logDir, LOG_FILE), "utf8");
      check("canary-absent-from-inspect-and-logs", !seen.includes(CANARY) && !log.includes(CANARY));
      const recs = log.trim().split("\n").map((l) => JSON.parse(l));
      check("egress-log-records-no-value", recs.some((r) => r.host === UPSTREAM_HOST && r.status === 200 && r.secret === "CANARY_TOKEN") && recs.some((r) => r.host === UNBOUND_HOST && r.status === 403));
    });
  } finally {
    for (const args of [["rm", "-f", upstream], ["network", "rm", upNet]]) {
      try {
        docker(args);
      } catch {
      }
    }
  }
  return results;
}

export async function main(env = process.env) {
  if (env.VITO_PROBE !== "1") return console.log("SKIP vito proxy probe: set VITO_PROBE=1 to run it");
  if (!dockerAvailable(cliDocker)) return console.log("SKIP vito proxy probe: docker is not available");
  const root = defaultRunDir();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const work = mkdtempSync(join(root, "probe-"));
  const logDir = join(work, "log");
  mkdirSync(logDir);
  const image = env.VITO_PROBE_IMAGE || "vito-proxy-probe";
  let results = [];
  try {
    spawnSync("docker", ["build", "-t", image, "-f", "vito/credential-proxy/image/Dockerfile", "vito/credential-proxy"], { stdio: "ignore" });
    results = await runProbe({ image, logDir, work });
  } catch (e) {
    console.log(`FAIL  probe aborted: ${String(e.message).split("\n")[0].replaceAll(CANARY, "[canary]")}`);
    process.exitCode = 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  for (const [id, ok] of results) console.log(`${ok ? "PASS" : "FAIL"}  ${id}`);
  if (results.length !== PROBE_CHECKS.length || results.some(([, ok]) => !ok)) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(`probe aborted before a verdict: ${String(e?.message ?? e).split("\n")[0]}`); process.exit(1); });
