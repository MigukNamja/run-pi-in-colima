import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MANAGER_CA_PATH, MANAGER_FORWARDER_PATH, MANAGER_STEWARD_PORT, managerAllowlist, managerEnv, managerNetworkArgs, managerRunArgs } from "../../src/proxylifecycle/proxylifecycle-manager.mjs";
import { loadEgressAllowlist } from "../../src/proxylifecycle/proxylifecycle-egress.mjs";
import { GITHUB_SENTINEL } from "../../src/proxylifecycle/proxylifecycle-github.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const TPL = join(ROOT, "bin", "lib", "slice", "tpl", "Dockerfile.manager.tpl");
const GOLDEN = join(ROOT, "harness", "fixtures", "templates", "Dockerfile.manager.golden");
const base = { network: "rpi-proxy-x", image: "rpi-manager:probe", runId: "x", caFile: "/tmp/ca.pem", forwarderDir: "/tmp/fwd" };

test("#1023 the run arguments join a named internal network with no host network, no caps and no privilege", () => {
  const args = managerRunArgs(base);
  assert.equal(args[args.indexOf("--network") + 1], "rpi-proxy-x");
  assert.deepEqual(args.slice(args.indexOf("--cap-drop"), args.indexOf("--cap-drop") + 2), ["--cap-drop", "ALL"]);
  assert.ok(args.includes("no-new-privileges"));
  for (const bad of ["--privileged", "--cap-add", "host", "--pid", "--ipc", "--add-host", "--device"]) assert.ok(!args.includes(bad), `${bad} must not appear`);
  assert.throws(() => managerRunArgs({ ...base, network: "host" }), /never the host network/);
  assert.throws(() => managerRunArgs({ ...base, forwarderDir: "" }), /forwarder directory/);
  assert.equal(args.at(-1), base.image);
});

test("#1023 the network is created internal and the forwarder and CA mount read-only", () => {
  assert.ok(managerNetworkArgs("n").includes("--internal"));
  const args = managerRunArgs(base);
  const mounts = args.filter((a, i) => args[i - 1] === "-v");
  assert.deepEqual(mounts, [`/tmp/ca.pem:${MANAGER_CA_PATH}:ro`, `/tmp/fwd:${MANAGER_FORWARDER_PATH}:ro`]);
});

test("#1023 no token reaches the container env: only the sentinel may carry a credential-shaped name", () => {
  const env = managerEnv();
  for (const [k, v] of Object.entries(env)) assert.ok(!/TOKEN|SECRET|PASSWORD|API_?KEY/i.test(k) || v === GITHUB_SENTINEL, `${k} carries a credential`);
  assert.match(managerEnv({ GH_TOKEN: GITHUB_SENTINEL }).GH_TOKEN, /placeholder/);
  assert.throws(() => managerEnv({ GH_TOKEN: "ghp_real" }), /credential/);
  assert.throws(() => managerRunArgs({ ...base, env: { OPENAI_API_KEY: "k" } }), /credential/);
});

test("#1023 the allowlist reaches the steward and the proxy, reuses #936's blocked list, and every entry says why", () => {
  const allow = managerAllowlist();
  assert.deepEqual(allow.reachable.map((e) => e.id), ["steward", "models", "github"], "growing the reachable list is a deliberate edit of this pin with a reason");
  assert.equal(allow.reachable[0].ports, MANAGER_STEWARD_PORT);
  assert.deepEqual(allow.blocked, loadEgressAllowlist().blocked);
  for (const id of ["internet-ip", "internet-dns", "host-gateway", "gateway-ssh", "gateway-docker", "internet-ipv6"]) assert.ok(allow.blocked.some((e) => e.id === id), `${id} stays blocked`);
  for (const e of [...allow.reachable, ...allow.blocked]) assert.ok(e.reason.length >= 40, `${e.id}: the reason is data`);
});

test("#1023 the template renders to its golden through the frozen pin and names pi only through the pin", () => {
  const dir = mkdtempSync(join(tmpdir(), "mgr-render-"));
  const dst = join(dir, "Dockerfile.manager");
  const r = spawnSync("bash", ["-c", `source ${JSON.stringify(join(ROOT, "bin", "lib", "slice", "render.sh"))} && render_template ${JSON.stringify(dst)} ${JSON.stringify(TPL)} PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = { stdout: readFileSync(dst, "utf8") };
  rmSync(dir, { recursive: true, force: true });
  assert.equal(out.stdout, readFileSync(GOLDEN, "utf8"));
  assert.match(out.stdout, /^RUN npm install -g @earendil-works\/pi-coding-agent@9\.9\.9$/m);
  assert.match(readFileSync(TPL, "utf8"), /^RUN npm install -g __PI_CLI_PKG__$/m);
});

test("#1023 the template bakes no credential, no key, no COPY and no hosts file; the forwarder and CA are mount points", () => {
  const tpl = readFileSync(TPL, "utf8");
  assert.doesNotMatch(tpl, /^\s*(COPY|ADD)\b/m, "nothing from a build context enters the image");
  assert.doesNotMatch(tpl, /GH_TOKEN|GITHUB_TOKEN|hosts\.yml|\.git-credentials|credential\.helper|BEGIN [A-Z ]*PRIVATE KEY|apt-get install[^\n]*\bgh\b/);
  assert.match(tpl, new RegExp(`mkdir -p [^\\n]*${MANAGER_FORWARDER_PATH}`));
  assert.match(tpl, new RegExp(`ENV SSL_CERT_FILE=${MANAGER_CA_PATH}`));
  assert.doesNotMatch(tpl, /ca\.key|\.key\b|\.pem[^\n]*COPY/);
});

test("#1023 the manager build context (the template's folder) holds no key or token file", () => {
  const names = readdirSync(join(ROOT, "bin", "lib", "slice", "tpl"));
  assert.ok(names.includes("Dockerfile.manager.tpl"));
  assert.deepEqual(names.filter((n) => /\.(key|pem|crt)$|token|secret|hosts\.yml|credentials/i.test(n)), []);
});
