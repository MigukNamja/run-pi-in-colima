import assert from "node:assert/strict";
import { chmodSync, readFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { VitoProxyError } from "./vitoproxy-shared.mjs";

const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

export const RUN_CA_DAYS = 30;
export const LEAF_DAYS = 2;

export const defaultRunDir = (env = process.env) => {
  assert(typeof env === "object", `defaultRunDir reads the run directory off ${typeof env}, and callers hand it the process env or a test env carrying VITO_RUN_DIR`);
  const dir = env.VITO_RUN_DIR || join(homedir(), ".cache", "run-pi-in-colima", "proxy-tls");
  assert(dir.length > 0, `defaultRunDir resolved a run directory of ${JSON.stringify(dir)}, and a CA under an empty directory would land where the run cannot find it`);
  return dir;
};

export const defaultOpenssl = (args) => {
  assert(Array.isArray(args), `defaultOpenssl runs ${typeof args}, and generateRunCa hands it the openssl argv it assembles`);
  assert(typeof args[0] === "string", `defaultOpenssl runs openssl ${args[0]}, and an argv without a subcommand is not an openssl invocation`);
  return execFileSync("openssl", args, { stdio: ["ignore", "pipe", "pipe"] });
};

export function caHosts(grants, extraHosts = []) {
  assert(Array.isArray(grants), `caHosts constrains the CA to ${typeof grants}, and generateRunCa hands it the grants of this run`);
  const hosts = [...new Set([...grants.flatMap((g) => g.hosts), ...extraHosts])];
  if (hosts.length === 0) throw new VitoProxyError("no granted hosts to constrain the CA to — pass a grant whose hosts names at least one host");
  for (const h of hosts) {
    if (!h.split(".").every((l) => HOST_LABEL.test(l))) throw new VitoProxyError(`host ${h} cannot be a CA name constraint — grant a plain DNS name, with no scheme, port, path or wildcard`);
  }
  assert(new Set(hosts).size === hosts.length, `caHosts kept ${new Set(hosts).size} of ${hosts.length} hosts distinct, and a duplicate in the constraints would ask openssl for the same name twice`);
  return hosts;
}

export function renderCaConfig(hosts, runId) {
  const conf = [
    "[req]",
    "distinguished_name = dn",
    "prompt = no",
    "x509_extensions = v3_ca",
    "[dn]",
    `CN = vito-run-${runId}`,
    "[v3_ca]",
    "basicConstraints = critical, CA:true, pathlen:0",
    "keyUsage = critical, keyCertSign, cRLSign",
    "subjectKeyIdentifier = hash",
    `nameConstraints = critical, ${[...hosts.map((h) => `permitted;DNS:${h}`), "excluded;IP:0.0.0.0/0.0.0.0", "excluded;IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0"].join(", ")}`,
    "",
  ].join("\n");
  assert(hosts.every((h) => conf.includes(`permitted;DNS:${h}`)), `renderCaConfig left ${hosts.filter((h) => !conf.includes(`permitted;DNS:${h}`))} out of the constraints, and a granted host missing from the CA would make openssl reject the leaf it signs for`);
  assert(conf.includes(`CN = vito-run-${runId}`), `renderCaConfig wrote the subject for run ${runId}, and a CA whose subject does not name the run signs leaves the run cannot prove apart`);
  return conf;
}

function assertConstrained(openssl, cert) {
  assert(typeof openssl === "function", `assertConstrained asks ${typeof openssl} what the CA holds, and generateRunCa hands it the openssl it minted the CA with`);
  assert(typeof cert === "string", `assertConstrained reads the constraints off ${typeof cert}, and generateRunCa hands it the cert path openssl just wrote`);
  const text = String(openssl(["x509", "-in", cert, "-noout", "-text"]) ?? "");
  if (!/Name Constraints/i.test(text)) throw new VitoProxyError("this openssl did not honour the CA name constraints; use OpenSSL 3 or a LibreSSL that supports nameConstraints in the config");
}

function realPathOf(path) {
  assert(typeof path === "string" && path.length > 0, `the real-path check resolves ${JSON.stringify(path)}, and a placement check needs a path to resolve before it compares`);
  try {
    return realpathSync(path);
  } catch (e) {
    assert(e.code === "ENOENT" || e.code === "ENOTDIR", `the real-path check hit ${e.code} resolving ${JSON.stringify(path)}, and only a path that does not exist yet walks up to its nearest existing ancestor`);
    const parent = dirname(path);
    if (parent === path) return resolve(path);
    return join(realPathOf(parent), basename(path));
  }
}

function assertOutside(dir, forbiddenRoots) {
  assert(typeof dir === "string", `assertOutside checks ${typeof dir}, and generateRunCa hands it the directory the CA is about to live in`);
  assert(Array.isArray(forbiddenRoots), `assertOutside checks against ${typeof forbiddenRoots}, and callers hand it the roots the CA must never sit inside`);
  const real = realPathOf(dir);
  for (const root of forbiddenRoots) {
    const r = realPathOf(root);
    if (real === r || real.startsWith(r + sep)) throw new VitoProxyError(`CA directory ${real} is inside ${r}`);
  }
}

function private700(path) {
  assert(typeof path === "string", `private700 makes ${typeof path} private, and generateRunCa hands it the directories the key and the public cert live in`);
  assert(path.length > 0, `private700 would lock ${JSON.stringify(path)}, and locking an empty path would hit the process's own directory`);
  mkdirSync(path, { mode: 0o700 });
  chmodSync(path, 0o700);
}

export function generateRunCa({ runId, grants, baseDir = defaultRunDir(), forbiddenRoots = [], openssl = defaultOpenssl, days = RUN_CA_DAYS, extraHosts = [] }) {
  assert(typeof openssl === "function", `generateRunCa mints the CA with ${typeof openssl}, and callers hand it the openssl runner or the default one`);
  const hosts = caHosts(grants, extraHosts);
  assertOutside(baseDir, forbiddenRoots);
  mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  const root = mkdtempSync(join(baseDir, `vito-ca-${runId}-`));
  chmodSync(root, 0o700);
  assertOutside(root, forbiddenRoots);
  try {
    const proxyDir = join(root, "proxy");
    const sandboxDir = join(root, "sandbox");
    private700(proxyDir);
    private700(sandboxDir);
    const conf = join(root, "ca.cnf");
    writeFileSync(conf, renderCaConfig(hosts, runId), { mode: 0o600 });
    const key = join(proxyDir, "ca.key");
    const cert = join(proxyDir, "ca.crt");
    openssl(["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", String(days), "-config", conf, "-keyout", key, "-out", cert]);
    if (!existsSync(key) || !existsSync(cert)) throw new VitoProxyError("CA generation produced no key and cert — the openssl it ran wrote neither, so check which openssl is on PATH and re-run");
    assertConstrained(openssl, cert);
    chmodSync(key, 0o600);
    const publicCert = join(sandboxDir, "ca.crt");
    writeFileSync(publicCert, readFileSync(cert), { mode: 0o644 });
    rmSync(conf);
    return { root, proxyDir, sandboxDir, hosts };
  } catch (e) {
    assert(e instanceof Error, `generateRunCa failed on ${typeof e}, and every failure on the mint path is an error carrying the message the run reports`);
    removeRunCa({ root });
    throw e;
  }
}

export function removeRunCa({ root }) {
  assert(typeof root === "string", `removeRunCa removes ${typeof root}, and callers hand it the directory generateRunCa minted`);
  assert(root.length > 0, `removeRunCa would remove ${JSON.stringify(root)}, and an empty root would delete the process's own working directory`);
  rmSync(root, { recursive: true, force: true });
}

export function withRunCa(options, fn) {
  assert(typeof fn === "function", `withRunCa runs ${typeof fn} inside the CA's life, and callers hand it the work the run does under the minted CA`);
  assert(typeof options === "object", `withRunCa mints the CA from ${typeof options}, and callers hand it the options generateRunCa needs`);
  const ca = generateRunCa(options);
  const done = () => {
    assert(typeof ca === "object", `done removes ${typeof ca}, and generateRunCa hands done the CA it minted`);
    assert(typeof ca.root === "string", `done removes the CA from ${typeof ca.root}, and a CA without a directory would leave its key and cert on disk`);
    removeRunCa(ca);
  };
  let result;
  try {
    result = fn(ca);
  } catch (e) {
    done();
    throw e;
  }
  if (result && typeof result.then === "function") return result.finally(done);
  done();
  return result;
}
