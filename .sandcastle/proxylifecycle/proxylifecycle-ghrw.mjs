import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  GH_RW_ALIAS,
  GH_RW_CA_SANDBOX_PATH,
  GH_RW_ENV_FILE,
  GH_RW_TOKEN_NAME,
  HAPROXY_IMAGE,
  PROXY_LABEL,
  PROXY_LABEL_STAGE,
  PROXY_LABEL_START,
  ProxyConfigError,
  parseEnvText,
} from "./proxylifecycle-shared.mjs";
import { dockerOut, waitUntilRunning } from "./proxylifecycle-docker.mjs";
import { GITHUB_PEM_PATH, GITHUB_TLS_PORT, writeGithubCa } from "./proxylifecycle-github.mjs";
import { haproxyConfig } from "./proxylifecycle-config.mjs";
import { describeFailedStart, verifyCopiedConfig } from "./proxylifecycle-postmortem.mjs";

export const GH_RW_LABEL = "runpi.ghrw";
export const GH_RW_NAME_PREFIX = "rpi-ghrw-";
const GH_RW_ORIGIN = `https://${GH_RW_ALIAS}:${GITHUB_TLS_PORT}/`;
const GITHUB_URL_FORMS = ["https://github.com/", "git@github.com:", "git@github.com/", "ssh://git@github.com/", "ssh://git@github.com:22/"];

export const GH_RW_DENIES = [
  "  acl is_receive path_end git-receive-pack",
  "  acl is_delete method DELETE",
  "  acl is_repo_root path_reg ^/api/(v3/)?repos/[^/]+/[^/]+/?$",
  "  acl is_admin path_sub -i /actions/ /hooks /keys /collaborators /protection /rulesets /environments /invitations /transfer /secrets",
  "  http-request deny deny_status 403 if !METH_GET !METH_HEAD !METH_POST !is_write",
  "  http-request deny deny_status 403 if is_api is_write is_admin",
  "  http-request deny deny_status 403 if is_api is_delete is_repo_root",
  "  http-request deny deny_status 403 if is_gql !METH_POST !METH_GET",
  "  http-request deny deny_status 403 if !is_api is_write !is_upload !is_receive",
  "  http-request deny deny_status 403 if !is_api is_write !METH_POST",
];

export function loadGhRwKeys(storeDir) {
  const file = join(storeDir, GH_RW_ENV_FILE);
  if (!existsSync(file)) return null;
  const mode = statSync(file).mode & 0o777;
  if (mode !== 0o600) throw new ProxyConfigError(`${file} is not 0600 (got ${mode.toString(8)}) — chmod 600 ${file}, then re-run`);
  const keys = parseEnvText(readFileSync(file, "utf8"));
  const names = Object.keys(keys);
  if (names.length !== 1 || names[0] !== GH_RW_TOKEN_NAME || !keys[GH_RW_TOKEN_NAME].trim()) {
    throw new ProxyConfigError(`${file} must hold exactly one non-empty ${GH_RW_TOKEN_NAME} line (found: ${names.join(", ") || "nothing"})`);
  }
  return keys;
}

export function ghrwConfig(keys, upstream = {}) {
  return haproxyConfig({ providers: {} }, keys, { github: { ...upstream, tokenName: GH_RW_TOKEN_NAME, denies: GH_RW_DENIES } });
}

export function repoSlugFromRemote(url) {
  const m = /^(?:https?:\/\/[^/]+\/|ssh:\/\/[^/]+\/|[^@/\s]+@[^:/\s]+:)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(String(url ?? "").trim());
  return m ? m[1] : "";
}

export function currentRepoSlug(cwd = process.cwd()) {
  const r = spawnSync("git", ["-C", cwd, "remote", "get-url", "origin"], { encoding: "utf8" });
  return r.status === 0 ? repoSlugFromRemote(r.stdout) : "";
}

export function ghrwClientEnv(caPath = GH_RW_CA_SANDBOX_PATH, repo = "") {
  const entries = [
    ...GITHUB_URL_FORMS.map((from) => [`url.${GH_RW_ORIGIN}.insteadOf`, from]),
    [`http.${GH_RW_ORIGIN}.sslCAInfo`, caPath],
    [`credential.${GH_RW_ORIGIN}.helper`, ""],
  ];
  const env = {
    GH_HOST: `${GH_RW_ALIAS}:${GITHUB_TLS_PORT}`,
    GH_TOKEN: "",
    GH_ENTERPRISE_TOKEN: "",
    SSL_CERT_FILE: caPath,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: String(entries.length),
  };
  if (repo) env.GH_REPO = repo;
  entries.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

export function ghrwMounts(caFile) {
  return [{ hostPath: caFile, sandboxPath: GH_RW_CA_SANDBOX_PATH, readonly: true }];
}

function networksOf(runDocker, container) {
  const out = dockerOut(runDocker, ["inspect", "-f", "{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}", container]);
  return String(out).split(/\s+/).filter(Boolean).sort();
}

export function assertGhRwMembership(runDocker, container, expected) {
  const got = networksOf(runDocker, container);
  const want = [...expected].sort();
  if (got.join(" ") !== want.join(" ")) {
    throw new ProxyConfigError(`the read-write GitHub sidecar ${container} is on networks [${got.join(", ")}], expected exactly [${want.join(", ")}] — its per-run network membership is the line between the interactive session and the AFK sandbox`);
  }
}

export function assertNoGhRwRoute(runDocker, network) {
  const out = String(dockerOut(runDocker, ["ps", "-a", "--filter", `network=${network}`, "--filter", `label=${GH_RW_LABEL}`, "--format", "{{.Names}}"])).trim();
  if (out) throw new ProxyConfigError(`network ${network} has a route to the read-write GitHub sidecar (${out.split("\n").join(", ")}) — only the interactive session's run network may`);
}

function rmDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
  }
}

export async function startGhRwSidecar(runDocker, { storeDir, keys, network, runId, started, internal, image }) {
  const name = `${GH_RW_NAME_PREFIX}${runId}`;
  const baseDir = join(homedir(), ".cache", "run-pi-in-colima");
  mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  const configDir = mkdtempSync(join(baseDir, "rpi-ghrw-"));
  chmodSync(configDir, 0o700);
  const teardown = async () => {
    try {
      runDocker(["rm", "-f", name]);
    } catch (e) {
      process.stderr.write(`credproxy: read-write GitHub sidecar removal failed (${e.message}) — the reaper collects it\n`);
    }
    rmDir(configDir);
  };
  try {
    const { caFile, pemFile } = writeGithubCa(configDir, GH_RW_ALIAS);
    const cfgText = ghrwConfig(keys);
    const cfgPath = join(configDir, "haproxy.cfg");
    writeFileSync(cfgPath, cfgText, { mode: 0o644 });
    runDocker(["create", "--name", name, "--network", network, "--network-alias", GH_RW_ALIAS,
      "--label", `${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--label", `${PROXY_LABEL_START}=${started}`, "--label", `${GH_RW_LABEL}=1`,
      "--env-file", join(storeDir, GH_RW_ENV_FILE), "--entrypoint", "haproxy", image ?? HAPROXY_IMAGE,
      "-f", "/usr/local/etc/haproxy/haproxy.cfg", "-db"]);
    runDocker(["cp", cfgPath, `${name}:/usr/local/etc/haproxy/haproxy.cfg`]);
    verifyCopiedConfig(runDocker, name, cfgText);
    runDocker(["cp", pemFile, `${name}:${GITHUB_PEM_PATH}`]);
    if (internal) runDocker(["network", "connect", "bridge", name]);
    runDocker(["start", name]);
    const verdict = await waitUntilRunning(runDocker, name);
    if (verdict) throw new ProxyConfigError(await describeFailedStart(runDocker, name, configDir, verdict, image ?? HAPROXY_IMAGE));
    assertGhRwMembership(runDocker, name, internal ? [network, "bridge"] : [network]);
    return { container: name, caFile, env: ghrwClientEnv(GH_RW_CA_SANDBOX_PATH, currentRepoSlug()), mounts: ghrwMounts(caFile), teardown };
  } catch (e) {
    await teardown();
    throw e;
  }
}
