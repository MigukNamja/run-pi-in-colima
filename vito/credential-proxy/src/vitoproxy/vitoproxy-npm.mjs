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
  return grants.some((g) => g.hosts.some((h) => GITHUB_HOSTS.includes(h)));
}

export function npmClientEnv(caFile = CA_FILE, alias = NETWORK_ALIAS) {
  const direct = `${LOOPBACK},${alias}`;
  return {
    npm_config_registry: `https://${alias}:${NPM_PORT}/`,
    NODE_EXTRA_CA_CERTS: caFile,
    npm_config_cafile: caFile,
    NO_PROXY: direct,
    no_proxy: direct,
    npm_config_noproxy: direct,
  };
}

function clean(headers) {
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !STRIPPED.includes(k) && !k.startsWith("x-forwarded-")));
}

export function createNpmRoute({ caCert, caKey, logDir, logFile, upstream = (host, port) => ({ host, port, secure: true }), alias = NETWORK_ALIAS }) {
  const record = (line) => appendFileSync(join(logDir, logFile), `${line}\n`);
  const leaf = leafCache({ caCert, caKey });
  const { host, port } = NPM_UPSTREAM;
  return https.createServer({
    SNICallback: (name, cb) => cb(null, tls.createSecureContext(leaf(name || alias))),
  }, (req, res) => {
    const log = (status, bytes) => record(logRecord({ host, port, method: req.method, status, bytes, secret: null }));
    if (req.method !== "GET") return log(403, refuse(res, "npm-route-read-only", host));
    req.headers = clean(req.headers);
    relay(req, res, { host, port, secure: true, path: req.url, upstream }, { done: log });
  });
}
