import assert from "node:assert";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  assert(typeof caFile === "string" && caFile.length > 0, `the client env pins a non-empty CA file path (got ${JSON.stringify(caFile)})`);
  const env = {
    GH_HOST: `${alias}:${GITHUB_TLS_PORT}`,
    GH_TOKEN: GITHUB_SENTINEL,
    GH_ENTERPRISE_TOKEN: GITHUB_SENTINEL,
    SSL_CERT_FILE: caFile,
    GIT_SSL_CAINFO: caFile,
    GIT_TERMINAL_PROMPT: "0",
  };
  assert(env.GH_HOST === `${alias}:${GITHUB_TLS_PORT}`, "the client env points gh at the proxy's TLS listener");
  assert(
    !Object.values(env).some((v) => String(v).includes("github.com")),
    "the client env never names github.com directly — every call rides the proxy",
  );
  return env;
}

function openssl(args, cwd) {
  assert(Array.isArray(args) && args.length > 0, `every openssl invocation carries arguments (got ${JSON.stringify(args)})`);
  assert(typeof cwd === "string" && cwd.length > 0, `openssl runs in a named working directory (got ${JSON.stringify(cwd)})`);
  const r = spawnSync("openssl", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new ProxyConfigError(`openssl ${args[0]} failed while generating the GitHub route's CA: ${(r.stderr || r.error?.message || "").trim().split("\n")[0]}`);
  assert(typeof r.stdout === "string", "the openssl run reports its output as text");
}

const CA_CNF = "[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=rpi-proxy-ca\n[ext]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n";
function sanCnf(alias) {
  assert(typeof alias === "string" && alias.length > 0, `the SAN config names a non-empty DNS alias (got ${JSON.stringify(alias)})`);
  const cnf = `subjectAltName=DNS:${alias},DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\n`;
  assert(cnf.includes(`subjectAltName=DNS:${alias},DNS:localhost,IP:127.0.0.1`), `the server certificate covers ${alias}, localhost and loopback`);
  assert(cnf.includes("basicConstraints=CA:FALSE"), "the server certificate is not itself a CA");
  return cnf;
}

export function writeGithubCa(configDir, alias = NETWORK_ALIAS) {
  assert(typeof configDir === "string" && configDir.length > 0, `the CA material is written into a named directory (got ${JSON.stringify(configDir)})`);
  writeFileSync(join(configDir, "ca.cnf"), CA_CNF);
  writeFileSync(join(configDir, "san.cnf"), sanCnf(alias));
  const signing = ["ca.key", "srv.key", "srv.csr", "srv.crt", "ca.srl"];
  try {
    openssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "2", "-config", "ca.cnf"], configDir);
    openssl(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-out", "srv.csr", "-subj", `/CN=${alias}`], configDir);
    openssl(["x509", "-req", "-in", "srv.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-out", "srv.crt", "-extfile", "san.cnf"], configDir);
  } catch (e) {
    for (const f of signing) rmSync(join(configDir, f), { force: true });
    throw e;
  }
  const pemFile = join(configDir, "ghproxy.pem");
  writeFileSync(pemFile, readFileSync(join(configDir, "srv.crt"), "utf8") + readFileSync(join(configDir, "srv.key"), "utf8"));
  chmodSync(pemFile, 0o644);
  for (const f of [...signing, "ca.cnf", "san.cnf"]) rmSync(join(configDir, f), { force: true });
  const caFile = join(configDir, "ca.crt");
  assert(existsSync(caFile) && existsSync(pemFile), `the CA certificate ${caFile} and the pem ${pemFile} both land on disk`);
  assert(!existsSync(join(configDir, "srv.key")), `the signing material does not survive the write — ${join(configDir, "srv.key")} is gone`);
  return { caFile, pemFile };
}

function requireToken(keys, name) {
  assert(typeof name === "string" && name.length > 0, `the token check names a non-empty key name (got ${JSON.stringify(name)})`);
  if (!String(keys?.[name] ?? "").trim()) {
    throw new ProxyConfigError(`the GitHub route needs a non-empty ${name} in its key file`);
  }
  assert(Boolean(String(keys[name]).trim()), "a surviving token is non-empty");
}

export function serverLine(host, port, { caFile, tls = true }) {
  assert(typeof host === "string" && host.length > 0, `the server line names a non-empty upstream host (got ${JSON.stringify(host)})`);
  assert(typeof caFile === "string" && caFile.length > 0, `a TLS upstream server line names the CA file it verifies against (got ${JSON.stringify(caFile)})`);
  const target = `${host}:${port}`;
  const line = tls ? `  server upstream ${target} ssl verify required ca-file ${caFile} sni str(${host})` : `  server upstream ${target}`;
  assert(line.includes(`server upstream ${target}`), `the server line dials the planned upstream host and port (planned ${target}, rendered '${line.trim()}')`);
  assert(tls === line.includes("ssl verify required"), "only a TLS upstream is dialed with ssl verify");
  assert(!tls || line.includes(`ssl verify required ca-file ${caFile}`), `a TLS upstream server verifies against the CA file ${caFile}`);
  assert(!tls || line.includes(`sni str(${host})`), `a TLS upstream server ${host} sends itself as SNI`);
  return line;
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
  const lines = [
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
    serverLine(u.gitHost, u.gitPort, { caFile: u.caFile }),
    "",
    "backend gh_api",
    `  http-request set-header Authorization "Bearer \${${tokenName}}"`,
    `  http-request set-header Host ${u.apiHost}`,
    "  http-request set-path %[path,regsub(^/api/v3,)]",
    "  http-request set-path %[path,regsub(^/api,)]",
    serverLine(u.apiHost, u.apiPort, { caFile: u.caFile }),
  ];
  assert(lines.every((l) => !l.includes(GITHUB_SENTINEL)), `no line of the config carries the placeholder credential ${GITHUB_SENTINEL}`);
  assert(lines.some((l) => l.includes(`env(${tokenName})`)) && lines.some((l) => l.includes(`Bearer \${${tokenName}}`)), `both backends read the token from the configured key name ${tokenName}`);
  return lines;
}
