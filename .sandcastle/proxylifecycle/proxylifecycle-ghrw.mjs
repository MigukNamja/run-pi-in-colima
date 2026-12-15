import assert from "node:assert";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  proxyTlsDir,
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
import { containerNetworks, dockerOut, sidecarTeardown, waitUntilRunning } from "./proxylifecycle-docker.mjs";
import { read0600EnvFile } from "./proxylifecycle-store.mjs";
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
  assert(typeof storeDir === "string" && storeDir.length > 0, `the read-write key load names a store directory, got ${JSON.stringify(storeDir)}`);
  const file = join(storeDir, GH_RW_ENV_FILE);
  const keys = read0600EnvFile(file, {
    missing: `no ${GH_RW_ENV_FILE} at ${file} — the read-write GitHub token has to be written there, 0600, outside the repo tree`,
    absent: null,
  });
  if (keys === null) return null;
  const names = Object.keys(keys);
  const single = names.length === 1 && names[0] === GH_RW_TOKEN_NAME && Boolean(keys[GH_RW_TOKEN_NAME].trim());
  if (!single) throw new ProxyConfigError(`${file} must hold exactly one non-empty ${GH_RW_TOKEN_NAME} line (found: ${names.join(", ") || "nothing"})`);
  assert(names.length === 1 && names[0] === GH_RW_TOKEN_NAME, `the key file load returns the map it read, holding exactly one ${GH_RW_TOKEN_NAME} (got ${names.join(", ")} for ${file})`);
  return keys;
}

export function ghrwConfig(keys, upstream = {}) {
  assert(typeof keys === "object" && keys !== null, `the read-write config renders from a key map (got ${typeof keys})`);
  const config = haproxyConfig({ providers: {} }, keys, { github: { ...upstream, tokenName: GH_RW_TOKEN_NAME, denies: GH_RW_DENIES } });
  assert(config.includes(`env(${GH_RW_TOKEN_NAME})`), `the read-write config reads its token from the ${GH_RW_TOKEN_NAME} key name (the rendered config names it ${config.includes(`env(${GH_RW_TOKEN_NAME})`)})`);
  assert(GH_RW_DENIES.every((d) => config.includes(d)), "every read-write deny rule reaches the rendered config");
  return config;
}

export function repoSlugFromRemote(url) {
  const m = /^(?:https?:\/\/[^/]+\/|ssh:\/\/[^/]+\/|[^@/\s]+@[^:/\s]+:)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(String(url ?? "").trim());
  const slug = m ? m[1] : "";
  assert(slug === "" || slug.includes("/"), `a parsed slug is owner/name or empty (parsed ${JSON.stringify(slug)} out of ${JSON.stringify(String(url ?? ""))})`);
  assert(slug === "" || !slug.includes("@"), `a parsed slug carries no userinfo from the remote URL (parsed ${JSON.stringify(slug)} out of ${JSON.stringify(String(url ?? ""))})`);
  return slug;
}

export function currentRepoSlug(cwd = process.cwd()) {
  assert(typeof cwd === "string" && cwd.length > 0, `the repo slug is read from a named directory (got ${JSON.stringify(cwd)})`);
  const r = spawnSync("git", ["-C", cwd, "remote", "get-url", "origin"], { encoding: "utf8" });
  const slug = r.status === 0 ? repoSlugFromRemote(r.stdout) : "";
  assert(r.status === 0 || slug === "", "a failed git remote lookup yields no slug");
  assert(slug === "" || slug.includes("/"), `the slug read from origin is owner/name or empty (origin '${cwd}' read ${JSON.stringify(slug)})`);
  return slug;
}

export function ghrwClientEnv(caPath = GH_RW_CA_SANDBOX_PATH, repo = "") {
  assert(typeof caPath === "string" && caPath.length > 0, `the read-write client env pins a CA path inside the sidecar (got ${JSON.stringify(caPath)})`);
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
  assert(
    Object.keys(env).filter((k) => /^GIT_CONFIG_KEY_\d+$/.test(k)).length === entries.length,
    "every rewritten git config entry reaches the client env",
  );
  assert(
    entries.every((_, i) => Object.hasOwn(env, `GIT_CONFIG_VALUE_${i}`)),
    `every declared git config index carries its value (${entries.length} entries were declared, the env carries ${JSON.stringify(entries.map((_, i) => Object.hasOwn(env, `GIT_CONFIG_VALUE_${i}`)))})`,
  );
  assert(
    entries.filter(([k]) => k.endsWith(".insteadOf")).length === GITHUB_URL_FORMS.length,
    "every known GitHub URL form is rewritten through the sidecar",
  );
  return env;
}

export function ghrwMounts(caFile) {
  assert(typeof caFile === "string" && caFile.length > 0, `the read-write sidecar mounts a named CA file (got ${JSON.stringify(caFile)})`);
  assert(caFile.startsWith("/"), "the mounted CA path is an absolute host path");
  return [{ hostPath: caFile, sandboxPath: GH_RW_CA_SANDBOX_PATH, readonly: true }];
}

export function assertGhRwMembership(runDocker, container, expected) {
  assert(typeof container === "string" && container.length > 0, `the membership check names a container, got ${typeof container}`);
  assert(Array.isArray(expected) && expected.length > 0, `the membership check expects at least one network for ${JSON.stringify(container)} (got ${JSON.stringify(expected)})`);
  const got = containerNetworks(runDocker, container);
  const want = [...expected].sort();
  if (got.join(" ") !== want.join(" ")) {
    throw new ProxyConfigError(`the read-write GitHub sidecar ${container} is on networks [${got.join(", ")}], expected exactly [${want.join(", ")}] — its per-run network membership is the line between the interactive session and the AFK sandbox`);
  }
}

export function assertNoGhRwRoute(runDocker, network) {
  assert(typeof network === "string" && network.length > 0, `the route check names a network to inspect (got ${JSON.stringify(network)})`);
  const out = String(dockerOut(runDocker, ["ps", "-a", "--filter", `network=${network}`, "--filter", `label=${GH_RW_LABEL}`, "--format", "{{.Names}}"])).trim();
  if (out) throw new ProxyConfigError(`network ${network} has a route to the read-write GitHub sidecar (${out.split("\n").join(", ")}) — only the interactive session's run network may`);
  assert(out === "", "a surviving network carries no route to the read-write sidecar");
}

function assertHandedBackEnv(env, rwToken) {
  const { GH_HOST: host } = env;
  assert(host?.startsWith(`${GH_RW_ALIAS}:`), `the handed-back client env points at the sidecar's listener (got ${JSON.stringify(host)})`);
  assert(!rwToken || !Object.values(env).some((v) => String(v).includes(rwToken)), `the handed-back client env carries no read-write token (${Object.keys(env).filter((k) => String(env[k]).includes(rwToken)).join(", ") || "no env value"} named it)`);
}

export async function startGhRwSidecar(runDocker, { storeDir, keys, network, runId, started, internal, image }) {
  assert(typeof runId === "string" && runId.length > 0, `the sidecar's name is built from a run id (got ${JSON.stringify(runId)})`);
  const name = `${GH_RW_NAME_PREFIX}${runId}`;
  const baseDir = proxyTlsDir();
  mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  const configDir = mkdtempSync(join(baseDir, "rpi-ghrw-"));
  chmodSync(configDir, 0o700);
  const teardown = sidecarTeardown(runDocker, { name, what: "read-write GitHub", configDir, baseDir });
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
    if (verdict) throw new ProxyConfigError(await describeFailedStart(runDocker, name, verdict, image ?? HAPROXY_IMAGE));
    assertGhRwMembership(runDocker, name, internal ? [network, "bridge"] : [network]);
    const env = ghrwClientEnv(GH_RW_CA_SANDBOX_PATH, currentRepoSlug());
    const handedBack = { container: name, caFile, env, mounts: ghrwMounts(caFile), teardown };
    assertHandedBackEnv(env, keys?.[GH_RW_TOKEN_NAME]);
    assert(existsSync(handedBack.caFile), `the sidecar hands back a CA file that exists (${JSON.stringify(handedBack.caFile)} is missing)`);
    return handedBack;
  } catch (e) {
    await teardown();
    throw e;
  }
}
