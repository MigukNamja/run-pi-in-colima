import assert from "node:assert/strict";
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
  assert(typeof docker === "function", `dockerAvailable asks ${typeof docker} whether the server answers, and main hands it the docker runner`);
  try {
    const out = docker(["version", "--format", "{{.Server.Version}}"]);
    assert(typeof out === "string", `dockerAvailable judged the server by ${typeof out}, and docker answers a server-version call with text`);
    return true;
  } catch {
    return false;
  }
}

export const dockerCli = (args, opts = {}) => {
  assert(Array.isArray(args), `dockerCli runs docker with ${typeof args}, and callers hand it the argv array`);
  assert(opts.input === undefined || typeof opts.input === "string", `dockerCli feeds docker ${typeof opts.input}, and callers hand it either no stdin or the handoff text`);
  return execFileSync("docker", args, { encoding: "utf8", input: opts.input, stdio: ["pipe", "pipe", "pipe"] });
};

const json = (text) => {
  assert(typeof text === "string", `json parses ${typeof text}, and the sandbox client answers with a line of JSON`);
  const out = JSON.parse(text.trim().split("\n").at(-1));
  assert(typeof out === "object" && out !== null, `json parsed ${typeof out} out of the client's answer, and the checks read the client's verdict as an object`);
  return out;
};

function startUpstream({ docker, ca, image, upNet, work, container }) {
  assert(typeof docker === "function", `startUpstream starts the upstream with ${typeof docker}, and runProbe hands it the docker runner`);
  assert(typeof container === "string", `startUpstream names the upstream container ${typeof container}, and docker runs it under a name the probe removes`);
  const leaf = mintLeaf({ host: UPSTREAM_HOST, caCert: join(ca.proxyDir, "ca.crt"), caKey: join(ca.proxyDir, "ca.key") });
  mkdirSync(join(work, "leaf"));
  writeFileSync(join(work, "leaf", "leaf.key"), leaf.key);
  writeFileSync(join(work, "leaf", "leaf.crt"), leaf.cert);
  docker(["run", "-d", "--name", container, "--network", upNet, "--network-alias", UPSTREAM_HOST, "-v", `${join(work, "leaf")}:/leaf:ro`, "--entrypoint", "node", image, "-e", UPSTREAM_SCRIPT]);
}

const sandbox = (docker, h, image, args) => {
  assert(typeof docker === "function", `sandbox runs ${typeof docker} inside the proxy's network, and runProbe hands it the docker runner`);
  assert(typeof h === "object", `sandbox runs under ${typeof h}, and withProxyCa hands it the handle whose network and env the sandbox joins`);
  return docker(["run", "--rm", "--network", h.network, ...Object.entries(h.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]), "-v", h.sandboxMount, "--entrypoint", "node", image, ...args]);
};

function inspectOut(docker, container) {
  assert(typeof docker === "function", `inspectOut reads ${typeof docker} for the canary scan, and runProbe hands it the docker runner`);
  assert(typeof container === "string", `inspectOut inspects ${typeof container}, and the scan reads the proxy container the run created`);
  return [docker(["inspect", container, "--format", "{{json .Config.Env}} {{json .Config.Cmd}}"]), docker(["logs", container]), docker(["top", container])].join("\n");
}

function cleanProbeRun({ docker, upstream, upNet }) {
  assert(typeof docker === "function", `cleanProbeRun tears the probe run down through ${typeof docker}, and runProbe hands it the same runner that created the network`);
  assert(typeof upNet === "string", `cleanProbeRun removes the ${typeof upNet} network, and runProbe creates it before the first check runs`);
  for (const args of [["rm", "-f", upstream], ["network", "rm", upNet]]) {
    try {
      docker(args);
    } catch (e) {
      console.log(`CLEANUP FAILED (${args.join(" ")}): ${e?.message ?? e} — the probe run leaves this behind`);
    }
  }
}

export async function runProbe({ docker = dockerCli, image, logDir, work }) {
  assert(typeof image === "string", `runProbe probes with ${typeof image}, and main hands it the image it just built`);
  assert(typeof logDir === "string", `runProbe reads the egress log from ${typeof logDir}, and main hands it the log directory it created`);
  const results = [];
  const check = (id, ok) => {
    assert(typeof id === "string", `check files the verdict of ${typeof id}, and every check runProbe runs is one of the PROBE_CHECKS ids`);
    assert(typeof ok === "boolean", `check filed ${typeof ok} as a verdict, and a check records whether the probe's condition held`);
    results.push([id, Boolean(ok)]);
  };
  const runId = `probe${Date.now()}`;
  const upNet = `vito-probe-up-${runId}`;
  const upstream = `vito-probe-upstream-${runId}`;
  docker(["network", "create", upNet]);
  try {
    const grants = parseGrants([{ name: "CANARY_TOKEN", value: CANARY, hosts: [UPSTREAM_HOST], header: "authorization", scheme: "Bearer" }]);
    await withProxyCa({ docker, runId, image, command: PROXY_COMMAND, logDir, grants }, async (h) => {
      docker(["network", "connect", upNet, names(runId).container]);
      startUpstream({ docker, ca: h.ca, image, upNet, work, container: upstream });
      await new Promise((r) => setTimeout(r, 2500));
      const client = (authority, header = "") => {
        assert(typeof authority === "string", `client connects to ${typeof authority}, and runProbe points it at the host:port the check tests`);
        assert(typeof header === "string", `client sends ${typeof header} as the header, and runProbe sends either the placeholder or none`);
        return json(sandbox(docker, h, image, ["-e", CLIENT_SCRIPT, authority, header]));
      };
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
    cleanProbeRun({ docker, upstream, upNet });
  }
  return results;
}

export async function main(env = process.env) {
  assert(typeof env === "object", `main reads ${typeof env}, and callers hand it the process env or a test env`);
  if (env.VITO_PROBE !== "1") return console.log("SKIP vito proxy probe: set VITO_PROBE=1 to run it");
  if (!dockerAvailable(dockerCli)) return console.log("SKIP vito proxy probe: docker is not available");
  const root = defaultRunDir();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const work = mkdtempSync(join(root, "probe-"));
  const logDir = join(work, "log");
  mkdirSync(logDir);
  let results = [];
  try {
    const image = env.VITO_PROBE_IMAGE || "vito-proxy-probe";
    spawnSync("docker", ["build", "-t", image, "-f", "vito/credential-proxy/image/Dockerfile", "vito/credential-proxy"], { stdio: "ignore" });
    results = await runProbe({ image, logDir, work });
  } catch (e) {
    assert(e instanceof Error, `the probe aborted on ${typeof e}, and every failure on the probe path is an error carrying a message to show`);
    console.log(`FAIL  probe aborted: ${String(e.message).split("\n")[0].replaceAll(CANARY, "[canary]")}`);
    process.exitCode = 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  for (const [id, ok] of results) console.log(`${ok ? "PASS" : "FAIL"}  ${id}`);
  if (results.length !== PROBE_CHECKS.length || results.some(([, ok]) => !ok)) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(`probe aborted before a verdict: ${String(e?.message ?? e).split("\n")[0]}`); process.exit(1); });
