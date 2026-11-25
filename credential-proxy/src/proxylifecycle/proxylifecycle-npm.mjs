import { GITHUB_PEM_PATH, SYSTEM_CA_FILE } from "./proxylifecycle-github.mjs";
import { NETWORK_ALIAS } from "./proxylifecycle-shared.mjs";

export const NPM_PLAIN_PORT = 8081;
export const NPM_TLS_PORT = 8444;

const DEFAULT_UPSTREAM = { host: "registry.npmjs.org", port: "443", caFile: SYSTEM_CA_FILE, plainPort: NPM_PLAIN_PORT, tlsPort: NPM_TLS_PORT, pemPath: GITHUB_PEM_PATH };

export function npmClientEnv(caFile, alias = NETWORK_ALIAS) {
  return {
    npm_config_registry: `https://${alias}:${NPM_TLS_PORT}/`,
    NODE_EXTRA_CA_CERTS: caFile,
    npm_config_cafile: caFile,
  };
}

export function npmConfigLines(route = {}) {
  const u = { ...DEFAULT_UPSTREAM, ...route };
  return [
    "",
    "frontend npm",
    `  bind *:${u.plainPort}`,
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
}
