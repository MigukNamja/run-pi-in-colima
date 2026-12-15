import assert from "node:assert/strict";
import https from "node:https";
import tls from "node:tls";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { leafCache } from "./vitoproxy-leaf.mjs";
import { logRecord } from "./vitoproxy-egresslog.mjs";
import { refuse, relay } from "./vitoproxy-forward.mjs";
import { NETWORK_ALIAS } from "./vitoproxy-shared.mjs";

export const NPM_PORT = 8444;
export const NPM_UPSTREAM = Object.freeze({ host: "registry.npmjs.org", port: 443 });
export const GITHUB_HOSTS = Object.freeze(["github.com", "api.github.com"]);
export const CA_FILE = "/ca/ca.crt";

const LOOPBACK = "127.0.0.1,localhost,::1";
const STRIPPED = ["authorization", "cookie", "forwarded"];

export function wantsNpmRoute(grants) {
  assert(Array.isArray(grants), `wantsNpmRoute looks over ${typeof grants}, and callers hand it the grants of this run`);
  assert(grants.every((g) => Array.isArray(g.hosts)), `wantsNpmRoute found a grant binding ${grants.filter((g) => !Array.isArray(g.hosts)).length} host-less grants, and a grant without a hosts list could not bind the npm route to github`);
  return grants.some((g) => g.hosts.some((h) => GITHUB_HOSTS.includes(h)));
}

export function vitoproxyNpmClientEnv(caFile = CA_FILE, alias = NETWORK_ALIAS) {
  assert(typeof caFile === "string", `vitoproxyNpmClientEnv trusts ${typeof caFile}, and callers hand it the CA cert path the npm route serves`);
  const direct = `${LOOPBACK},${alias}`;
  const env = {
    npm_config_registry: `https://${alias}:${NPM_PORT}/`,
    NODE_EXTRA_CA_CERTS: caFile,
    npm_config_cafile: caFile,
    NO_PROXY: direct,
    no_proxy: direct,
    npm_config_noproxy: direct,
  };
  assert(Object.values(env).every((v) => typeof v === "string"), `vitoproxyNpmClientEnv set ${Object.values(env).filter((v) => typeof v !== "string").length} values that are not strings, and an env npm reads must be text`);
  return env;
}

function clean(headers) {
  assert(typeof headers === "object", `clean strips ${typeof headers}, and the npm route hands it the request's headers`);
  const out = Object.fromEntries(Object.entries(headers).filter(([k]) => !STRIPPED.includes(k) && !k.startsWith("x-forwarded-")));
  assert(!Object.keys(out).some((k) => STRIPPED.includes(k) || k.startsWith("x-forwarded-")), `clean kept ${Object.keys(out).filter((k) => STRIPPED.includes(k) || k.startsWith("x-forwarded-"))} past its filter, and a surviving credential header would reach the registry the npm route exists to shield`);
  return out;
}

export function createNpmRoute({ caCert, caKey, logDir, logFile, upstream = (host, port) => ({ host, port, secure: true }), alias = NETWORK_ALIAS }) {
  assert(typeof caCert === "string", `createNpmRoute serves with ${typeof caCert}, and startServer hands it the run CA's certificate path`);
  assert(typeof logDir === "string", `createNpmRoute logs to ${typeof logDir}, and the access log directory the route writes must be a path`);
  const record = (line) => {
    assert(typeof line === "string", `record appends ${typeof line}, and logRecord renders each egress entry as a line of JSON`);
    assert(line.length > 0, `record appended an empty line, and a blank entry would file nothing in the access log`);
    return appendFileSync(join(logDir, logFile), `${line}\n`);
  };
  const leaf = leafCache({ caCert, caKey });
  const { host, port } = NPM_UPSTREAM;
  return https.createServer({
    SNICallback: (name, cb) => cb(null, tls.createSecureContext(leaf(name || alias))),
  }, (req, res) => {
    const log = (status, bytes) => {
      assert(Number.isInteger(status), `log files status ${status}, and every entry the npm route logs carries a 403 or the relay's own status`);
      assert(Number.isInteger(bytes), `log files ${bytes} bytes, and a count that is not whole would misstate what crossed the route`);
      return record(logRecord({ host, port, method: req.method, status, bytes, secret: null }));
    };
    if (req.method !== "GET") return log(403, refuse(res, "npm-route-read-only", host));
    req.headers = clean(req.headers);
    relay(req, res, { host, port, secure: true, path: req.url, upstream }, { done: log });
  });
}
