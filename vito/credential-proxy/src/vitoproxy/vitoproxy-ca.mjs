import { chmodSync, readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { VitoProxyError } from "./vitoproxy-shared.mjs";

const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

export const defaultRunDir = (env = process.env) => env.VITO_RUN_DIR || join(homedir(), ".cache", "run-pi-in-colima", "proxy-tls");

export const defaultOpenssl = (args) => execFileSync("openssl", args, { stdio: ["ignore", "pipe", "pipe"] });

export function caHosts(grants, extraHosts = []) {
  const hosts = [...new Set([...grants.flatMap((g) => g.hosts), ...extraHosts])];
  if (hosts.length === 0) throw new VitoProxyError("no granted hosts to constrain the CA to — pass a grant whose hosts names at least one host");
  for (const h of hosts) {
    if (!h.split(".").every((l) => HOST_LABEL.test(l))) throw new VitoProxyError(`host ${h} cannot be a CA name constraint — grant a plain DNS name, with no scheme, port, path or wildcard`);
  }
  return hosts;
}

export function renderCaConfig(hosts, runId) {
  return [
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
}

function assertConstrained(openssl, cert) {
  const text = String(openssl(["x509", "-in", cert, "-noout", "-text"]) ?? "");
  if (!/Name Constraints/i.test(text)) throw new VitoProxyError("this openssl did not honour the CA name constraints; use OpenSSL 3 or a LibreSSL that supports nameConstraints in the config");
}

function assertOutside(dir, forbiddenRoots) {
  const real = resolve(dir);
  for (const root of forbiddenRoots) {
    const r = resolve(root);
    if (real === r || real.startsWith(r + sep)) throw new VitoProxyError(`CA directory ${real} is inside ${r}`);
  }
}

function private700(path) {
  mkdirSync(path, { mode: 0o700 });
  chmodSync(path, 0o700);
}

export function generateRunCa({ runId, grants, baseDir = defaultRunDir(), forbiddenRoots = [], openssl = defaultOpenssl, days = 1, extraHosts = [] }) {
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
    removeRunCa({ root });
    throw e;
  }
}

export function removeRunCa({ root }) {
  rmSync(root, { recursive: true, force: true });
}

export function withRunCa(options, fn) {
  const ca = generateRunCa(options);
  const done = () => removeRunCa(ca);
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
