import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { NETWORK_ALIAS, ProxyConfigError } from "./proxylifecycle-shared.mjs";

export const GITHUB_TOKEN_NAME = "GH_READONLY_TOKEN";
export const GITHUB_PLAIN_PORT = 8080;
export const GITHUB_TLS_PORT = 8443;
export const GITHUB_SENTINEL = "placeholder-not-a-credential";
export const GITHUB_PEM_PATH = "/usr/local/etc/haproxy/ghproxy.pem";
export const SYSTEM_CA_FILE = "/etc/ssl/certs/ca-certificates.crt";

const DEFAULT_UPSTREAM = { gitHost: "github.com", gitPort: "443", apiHost: "api.github.com", apiPort: "443", caFile: SYSTEM_CA_FILE, plainPort: GITHUB_PLAIN_PORT, tlsPort: GITHUB_TLS_PORT, pemPath: GITHUB_PEM_PATH };

export function githubClientEnv(caFile, alias = NETWORK_ALIAS) {
  return {
    GH_HOST: `${alias}:${GITHUB_TLS_PORT}`,
    GH_TOKEN: GITHUB_SENTINEL,
    GH_ENTERPRISE_TOKEN: GITHUB_SENTINEL,
    SSL_CERT_FILE: caFile,
    GIT_SSL_CAINFO: caFile,
    GIT_TERMINAL_PROMPT: "0",
  };
}

function openssl(args, cwd) {
  const r = spawnSync("openssl", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new ProxyConfigError(`openssl ${args[0]} failed while generating the GitHub route's CA: ${(r.stderr || r.error?.message || "").trim().split("\n")[0]}`);
}

const CA_CNF = "[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=rpi-proxy-ca\n[ext]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n";
const sanCnf = (alias) => `subjectAltName=DNS:${alias},DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\n`;

export function writeGithubCa(configDir, alias = NETWORK_ALIAS) {
  writeFileSync(join(configDir, "ca.cnf"), CA_CNF);
  writeFileSync(join(configDir, "san.cnf"), sanCnf(alias));
  openssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "2", "-config", "ca.cnf"], configDir);
  openssl(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-out", "srv.csr", "-subj", `/CN=${alias}`], configDir);
  openssl(["x509", "-req", "-in", "srv.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-out", "srv.crt", "-extfile", "san.cnf"], configDir);
  const pemFile = join(configDir, "ghproxy.pem");
  writeFileSync(pemFile, readFileSync(join(configDir, "srv.crt"), "utf8") + readFileSync(join(configDir, "srv.key"), "utf8"));
  chmodSync(pemFile, 0o644);
  for (const f of ["ca.key", "srv.key", "srv.csr", "srv.crt", "ca.srl", "ca.cnf", "san.cnf"]) rmSync(join(configDir, f), { force: true });
  return { caFile: join(configDir, "ca.crt"), pemFile };
}

function requireToken(keys, name) {
  if (!String(keys?.[name] ?? "").trim()) {
    throw new ProxyConfigError(`the GitHub route needs a non-empty ${name} in its key file`);
  }
}

function serverLine(host, port, caFile) {
  return `  server upstream ${host}:${port} ssl verify required ca-file ${caFile} sni str(${host})`;
}

export const READ_ONLY_DENIES = [
  "  http-request deny deny_status 403 if is_push or is_pushq",
  "  http-request deny deny_status 403 if !METH_GET !METH_HEAD !METH_POST !is_write",
  "  http-request deny deny_status 403 if is_gql has_mutation",
  "  http-request deny deny_status 403 if is_api is_write !is_gql",
  "  http-request deny deny_status 403 if is_gql !METH_POST !METH_GET",
  "  http-request deny deny_status 403 if !is_api is_write !is_upload",
  "  http-request deny deny_status 403 if !is_api is_write !METH_POST",
];

export const META_ANSWER = [
  "  acl is_meta path /api/v3/meta",
  `  http-request return status 200 content-type application/json string '{"installed_version":"3.21.0"}' if is_meta METH_GET`,
];

export function githubConfigLines(github = {}, keys) {
  const { tokenName = GITHUB_TOKEN_NAME, denies = READ_ONLY_DENIES, ...upstream } = github;
  requireToken(keys, tokenName);
  const u = { ...DEFAULT_UPSTREAM, ...upstream };
  return [
    "",
    "frontend github",
    `  bind *:${u.plainPort}`,
    `  bind *:${u.tlsPort} ssl crt ${u.pemPath}`,
    "  option http-buffer-request",
    "  http-request normalize-uri fragment-strip",
    "  http-request normalize-uri percent-decode-unreserved strict",
    "  http-request normalize-uri path-merge-slashes",
    "  http-request normalize-uri path-strip-dot",
    "  http-request normalize-uri path-strip-dotdot full",
    "  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }",
    "  acl is_api path_beg /api/",
    "  acl is_gql path /api/graphql",
    "  acl is_push path_sub git-receive-pack",
    "  acl is_pushq query -m sub git-receive-pack",
    "  acl is_upload path_end git-upload-pack",
    "  acl has_mutation req.body -m sub -i mutation",
    "  acl is_write method POST PUT PATCH DELETE",
    ...denies,
    ...META_ANSWER,
    "  http-request del-header Authorization",
    "  http-request del-header X-Forwarded- -m beg",
    "  http-request del-header Forwarded",
    "  use_backend gh_api if is_api",
    "  default_backend gh_git",
    "",
    "backend gh_git",
    `  http-request set-var(txn.pat) env(${tokenName})`,
    '  http-request set-header Authorization "Basic %[str(x-access-token:),concat(,txn.pat),base64]"',
    `  http-request set-header Host ${u.gitHost}`,
    serverLine(u.gitHost, u.gitPort, u.caFile),
    "",
    "backend gh_api",
    `  http-request set-header Authorization "Bearer \${${tokenName}}"`,
    `  http-request set-header Host ${u.apiHost}`,
    "  http-request set-path %[path,regsub(^/api/v3,)]",
    "  http-request set-path %[path,regsub(^/api,)]",
    serverLine(u.apiHost, u.apiPort, u.caFile),
  ];
}
