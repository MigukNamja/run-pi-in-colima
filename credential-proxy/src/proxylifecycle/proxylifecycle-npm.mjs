import assert from "node:assert";
import { GITHUB_PEM_PATH, SYSTEM_CA_FILE } from "./proxylifecycle-github.mjs";
import { NETWORK_ALIAS } from "./proxylifecycle-shared.mjs";

export const NPM_TLS_PORT = 8444;

const DEFAULT_UPSTREAM = { host: "registry.npmjs.org", port: "443", caFile: SYSTEM_CA_FILE, tlsPort: NPM_TLS_PORT, pemPath: GITHUB_PEM_PATH };

export function lifecycleNpmClientEnv(caFile, alias = NETWORK_ALIAS) {
  assert(typeof caFile === "string" && caFile.length > 0, `the npm client needs a real CA bundle path (got ${JSON.stringify(caFile)})`);
  const env = {
    npm_config_registry: `https://${alias}:${NPM_TLS_PORT}/`,
    NODE_EXTRA_CA_CERTS: caFile,
    npm_config_cafile: caFile,
  };
  assert(env.npm_config_registry.includes(`${alias}:${NPM_TLS_PORT}`), `the npm registry routes through the ${alias} alias and its ${String(NPM_TLS_PORT)} TLS port (built registry ${JSON.stringify(env.npm_config_registry)})`);
  assert(env.NODE_EXTRA_CA_CERTS === caFile && env.npm_config_cafile === caFile, `node and npm both trust the same CA bundle (node trusts ${JSON.stringify(env.NODE_EXTRA_CA_CERTS)}, npm trusts ${JSON.stringify(env.npm_config_cafile)}, the client was handed ${JSON.stringify(caFile)})`);
  return env;
}

export function npmConfigLines(route = {}) {
  assert(typeof route === "object" && route !== null, `the npm route overrides arrive as an object (got ${JSON.stringify(route)})`);
  const u = { ...DEFAULT_UPSTREAM, ...route };
  const lines = [
    "",
    "frontend npm",
    `  bind *:${u.tlsPort} ssl crt ${u.pemPath}`,
    "  http-request normalize-uri fragment-strip",
    "  http-request normalize-uri path-merge-slashes",
    "  http-request normalize-uri path-strip-dot",
    "  http-request normalize-uri path-strip-dotdot full",
    "  http-request deny deny_status 403 if !METH_GET",
    "  http-request del-header Authorization",
    "  http-request del-header Cookie",
    "  http-request del-header X-Forwarded- -m beg",
    "  http-request del-header Forwarded",
    "  default_backend npm_registry",
    "",
    "backend npm_registry",
    `  http-request set-header Host ${u.host}`,
    `  server upstream ${u.host}:${u.port} ssl verify required ca-file ${u.caFile} sni str(${u.host})`,
  ];
  assert(lines.includes("frontend npm") && lines.includes("backend npm_registry"), `the generated config declares both the npm frontend and its backend (declared ${JSON.stringify(lines.filter((l) => /^(frontend|backend) /.test(l)))})`);
  assert(lines.some((l) => l.includes(`server upstream ${u.host}:${u.port}`)), `the npm backend dials the routed upstream host and port (upstream ${u.host}:${u.port} is missing from ${JSON.stringify(lines.filter((l) => l.includes("server upstream")))})`);
  return lines;
}
