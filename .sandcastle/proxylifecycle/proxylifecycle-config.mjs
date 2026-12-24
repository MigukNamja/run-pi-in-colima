import assert from "node:assert";
import { ProxyConfigError, isLocalUpstream } from "./proxylifecycle-shared.mjs";
import { githubConfigLines, serverLine, SYSTEM_CA_FILE } from "./proxylifecycle-github.mjs";
import { npmConfigLines } from "./proxylifecycle-npm.mjs";
import { providerUpstream } from "./proxylifecycle-store.mjs";

const ALLOWED_POST_PATHS = ["/v1/chat/completions", "/v1/completions", "/v1/messages"];
const ALLOWED_POST_PATHS_LOCAL = ["/v1/embeddings", "/v1/systemone"];
const ALLOWED_GET_PATHS = ["/v1/models"];
const ALLOWED_GET_PATHS_LOCAL = ["/health", "/props"];

export const STEWARD_PORT = 4400;
export const STEWARD_UPSTREAM = `host.docker.internal:${STEWARD_PORT}`;
const STEWARD_PATH = "^/api/vito/(health|managers/[^/]+/(tasks|task-message|task-cancel|task-retry|actions))$";

export const GATEWAY_PORT = 4410;
const GATEWAY_PATH = "^/v1/(report|dispatch|issues/[0-9]+|issues/[0-9]+/labels)$";

export const CONFIG_HEADER_LINES = [
  "global",
  "  log stdout format raw local0",
  "  maxconn 256",
  "  expose-experimental-directives",
  "",
  "defaults",
  "  log global",
  "  mode http",
  "  option httplog",
  "  option dontlognull",
  "  timeout http-request 10s",
  "  timeout connect 10s",
  "  timeout client 10m",
  "  timeout server 10m",
];

function listenerAuth(name, entry, keys) {
  assert(typeof name === "string" && name.length > 0, `the auth check names the provider it judges (got ${JSON.stringify(name)})`);
  if (!entry.apiKeyEnv) return null;
  const value = keys?.[entry.apiKeyEnv];
  if (!value || !String(value).trim()) {
    throw new ProxyConfigError(`provider '${name}' needs a non-empty ${entry.apiKeyEnv} in the provider key file — re-run bin/migrate-proxy-stage1.sh`);
  }
  assert(Boolean(String(value).trim()), "a surviving listener auth key is non-empty");
  assert(Object.hasOwn(keys ?? {}, entry.apiKeyEnv), `the listener's auth name is one the key file supplies (got ${JSON.stringify(entry.apiKeyEnv)} against ${JSON.stringify(Object.keys(keys ?? {}))})`);
  return entry.apiKeyEnv;
}

function listenerPlan(name, entry, keys) {
  const parsed = providerUpstream(name, entry, { advice: " — set the provider's baseUrl in models.json to an absolute http(s) URL, re-derive the store, then re-run" });
  assert(parsed.hostname.length > 0, `a surviving provider upstream carries a hostname (got '${parsed.hostname}' from ${JSON.stringify(entry.upstream)})`);
  const upstream = parsed;
  const tls = upstream.protocol === "https:";
  const plan = {
    name,
    port: entry.port,
    listenName: `p_${name.replace(/[^A-Za-z0-9_-]/g, "_")}`,
    upstream,
    tls,
    upstreamPort: upstream.port || (tls ? "443" : "80"),
    hostHeaderValue: upstream.port ? `${upstream.hostname}:${upstream.port}` : upstream.hostname,
    postPaths: isLocalUpstream(entry.upstream) ? [...ALLOWED_POST_PATHS, ...ALLOWED_POST_PATHS_LOCAL] : ALLOWED_POST_PATHS,
    getPaths: isLocalUpstream(entry.upstream) ? [...ALLOWED_GET_PATHS, ...ALLOWED_GET_PATHS_LOCAL] : ALLOWED_GET_PATHS,
    apiKeyEnv: listenerAuth(name, entry, keys),
  };
  assert(Number.isInteger(plan.port) && plan.port > 0, `a listener plan carries a real port (got ${JSON.stringify(plan.port)}); the port is the store entry's, so re-derive the store if it is not a positive integer`);
  assert(plan.getPaths.includes("/v1/models"), "every listener plan allows GET /v1/models; the allowlist is the module's own constant, so a failure here means that constant lost the path");
  assert(
    plan.getPaths.every((p) => !ALLOWED_POST_PATHS.includes(p)),
    "a GET allowlist never carries a POST path; both lists are the module's own constants, so a failure here means the two have started to overlap",
  );
  return plan;
}

function renderListenerAuthLines(lines, plan) {
  assert(Array.isArray(lines), `the auth renderer appends to a list of config lines (got ${typeof lines})`);
  if (!plan.apiKeyEnv) {
    lines.push("  http-request del-header Authorization");
    lines.push("  http-request del-header x-api-key");
  } else {
    lines.push(`  http-request set-header Authorization "Bearer \${${plan.apiKeyEnv}}"`);
    lines.push("  http-request del-header x-api-key");
  }
  assert(lines.filter((l) => l.includes("Authorization")).length === 1, "the auth pass touches Authorization exactly once");
  assert(lines.includes("  http-request del-header x-api-key"), "the auth pass drops the client-supplied x-api-key");
}

function renderServerLine(plan) {
  const target = `${plan.upstream.hostname}:${plan.upstreamPort}`;
  const line = serverLine(plan.upstream.hostname, plan.upstreamPort, { caFile: SYSTEM_CA_FILE, tls: plan.tls });
  assert(line.includes(`server upstream ${target}`), `the server line dials the planned upstream host and port (planned ${target}, rendered '${line.trim()}')`);
  assert(plan.tls === line.includes("ssl verify required"), "only a TLS upstream is dialed with ssl verify");
  return line;
}

function renderListenerLines(plan) {
  const lines = [
    "",
    `listen ${plan.listenName}`,
    `  bind *:${plan.port}`,
    "  http-request normalize-uri fragment-strip",
    "  http-request normalize-uri percent-decode-unreserved strict",
    "  http-request normalize-uri path-merge-slashes",
    "  http-request normalize-uri path-strip-dot",
    "  http-request normalize-uri path-strip-dotdot full",
    "  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }",
    "  http-request deny deny_status 403 if !METH_POST !METH_GET",
    `  http-request deny deny_status 403 if METH_POST ${plan.postPaths.map((p) => `!{ path_reg ^${p}$ }`).join(" ")}`,
    `  http-request deny deny_status 403 if METH_GET ${plan.getPaths.map((p) => `!{ path_reg ^${p}$ }`).join(" ")}`,
    "  http-request del-header X-Forwarded- -m beg",
    "  http-request del-header Forwarded",
    `  http-request set-header Host ${plan.hostHeaderValue}`,
  ];
  renderListenerAuthLines(lines, plan);
  lines.push(renderServerLine(plan));
  assert(
    lines.includes(`listen ${plan.listenName}`),
    `the rendered block opens on the plan's own listen line (listenName ${JSON.stringify(plan.listenName)}); the line is built from the plan's listenName, so a failure here means the plan reached the renderer without one`,
  );
  assert(
    lines.includes("  http-request deny deny_status 403 if !METH_POST !METH_GET"),
    "the listener refuses every method but POST and GET; that deny line is the module's own constant, so a failure here means the template lost it",
  );
  assert(
    lines[lines.length - 1].startsWith("  server upstream "),
    "the listener block ends on its upstream server line; the last line is the one renderServerLine appended, so a failure here means that renderer stopped emitting its server line",
  );
  return lines;
}

const IPV4_CIDR = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;

export function stewardConfigLines(subnet) {
  if (!IPV4_CIDR.test(String(subnet))) throw new ProxyConfigError(`the steward listener needs the run network's IPv4 subnet to refuse other sources (got '${subnet}')`);
  const lines = [
    "",
    "listen steward",
    `  bind *:${STEWARD_PORT}`,
    `  tcp-request connection reject unless { src ${subnet} }`,
    "  http-request normalize-uri fragment-strip",
    "  http-request normalize-uri percent-decode-unreserved strict",
    "  http-request normalize-uri path-merge-slashes",
    "  http-request normalize-uri path-strip-dot",
    "  http-request normalize-uri path-strip-dotdot full",
    "  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }",
    "  http-request deny deny_status 403 if !METH_POST !METH_GET",
    `  http-request deny deny_status 403 if !{ path_reg ${STEWARD_PATH} }`,
    "  http-request del-header X-Forwarded- -m beg",
    "  http-request del-header Forwarded",
    "  http-request del-header Origin",
    "  http-request del-header x-vito-token",
    `  http-request set-header Host 127.0.0.1:${STEWARD_PORT}`,
    `  server steward ${STEWARD_UPSTREAM}`,
  ];
  assert(
    lines.includes(`  tcp-request connection reject unless { src ${subnet} }`),
    `the steward listener refuses sources outside the run network (the ${subnet} reject line is missing from the ${lines.length} rendered lines)`,
  );
  assert(lines.some((l) => l.includes(STEWARD_PATH)), `the steward listener admits only the ${STEWARD_PATH} API paths (no rendered line carries them)`);
  return lines;
}

export function gatewayConfigLines(subnet, upstreamPort) {
  if (!IPV4_CIDR.test(String(subnet))) throw new ProxyConfigError(`the gateway listener needs the run network's IPv4 subnet to refuse other sources (got '${subnet}')`);
  if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) throw new ProxyConfigError(`the gateway listener needs the agent gateway's port (got '${upstreamPort}')`);
  const lines = [
    "",
    "listen gateway",
    `  bind *:${GATEWAY_PORT}`,
    `  tcp-request connection reject unless { src ${subnet} }`,
    "  http-request normalize-uri fragment-strip",
    "  http-request normalize-uri percent-decode-unreserved strict",
    "  http-request normalize-uri path-merge-slashes",
    "  http-request normalize-uri path-strip-dot",
    "  http-request normalize-uri path-strip-dotdot full",
    "  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }",
    "  http-request deny deny_status 403 if !METH_POST !METH_GET !METH_PUT",
    `  http-request deny deny_status 403 if !{ path_reg ${GATEWAY_PATH} }`,
    "  http-request del-header X-Forwarded- -m beg",
    "  http-request del-header Forwarded",
    "  http-request del-header Origin",
    "  http-request del-header x-vito-token",
    "  http-request del-header x-vito-host-token",
    `  http-request set-header Host 127.0.0.1:${upstreamPort}`,
    `  server gateway host.docker.internal:${upstreamPort}`,
  ];
  assert(
    lines.includes(`  tcp-request connection reject unless { src ${subnet} }`),
    `the gateway listener refuses sources outside the run network (the ${subnet} reject line is missing from the ${lines.length} rendered lines)`,
  );
  assert(
    lines.includes(`  server gateway host.docker.internal:${upstreamPort}`),
    `the gateway listener forwards to the agent gateway's own port ${upstreamPort} (no rendered server line names it)`,
  );
  return lines;
}

function assertUniqueListeners(plans, config) {
  assert(typeof config === "string" && config.length > 0, `the uniqueness gate reads the rendered config as text, got ${typeof config}`);
  assert(Array.isArray(plans), `the uniqueness gate judges the listener plans it rendered, got ${typeof plans}`);
  const listenNames = [...config.matchAll(/^listen (\S+)/gm)].map((m) => m[1]);
  const dupeName = [...new Set(listenNames.filter((n, i) => listenNames.indexOf(n) !== i))][0];
  if (dupeName !== undefined) {
    const owners = plans.filter((p) => p.listenName === dupeName).map((p) => `'${p.name}'`).join(" and ");
    throw new ProxyConfigError(`the listen name ${dupeName} is claimed by more than one listener${owners ? ` — by providers ${owners}` : ""}; rename the provider so every listen block keeps its own name`);
  }
  const bindPorts = [...config.matchAll(/^\s+bind \*:(\d+)/gm)].map((m) => Number(m[1]));
  const dupePort = [...new Set(bindPorts.filter((p, i) => bindPorts.indexOf(p) !== i))][0];
  if (dupePort !== undefined) {
    throw new ProxyConfigError(`the bind port ${dupePort} is claimed by more than one listener — two bind lines on one port make the second fail or shadow the first; give each provider its own port in the store`);
  }
}

export function haproxyConfig(store, keys, opts = {}) {
  assert(typeof store?.providers === "object" && store.providers !== null, `the config renders from a store carrying providers (got ${JSON.stringify(Object.keys(store ?? {}))})`);
  const plans = Object.entries(store.providers).map(([name, entry]) => listenerPlan(name, entry, keys));
  const lines = [...CONFIG_HEADER_LINES];
  for (const plan of plans) lines.push(...renderListenerLines(plan));
  if (opts.github) lines.push(...githubConfigLines(opts.github, keys));
  if (opts.npm) lines.push(...npmConfigLines(opts.npm));
  if (opts.steward) lines.push(...stewardConfigLines(opts.stewardSubnet));
  if (opts.gateway) lines.push(...gatewayConfigLines(opts.gatewaySubnet, opts.gateway.port));
  lines.push("");
  const config = lines.join("\n");
  assertUniqueListeners(plans, config);
  assert(!config.includes("undefined"), "no rendered line carries an undefined substitution");
  assert(
    Object.keys(store.providers).every((name) => config.includes(`listen p_${name.replace(/[^A-Za-z0-9_-]/g, "_")}`)),
    "every stored provider gets its own listen block",
  );
  assert(
    Boolean(opts.steward) === config.includes("listen steward") && Boolean(opts.gateway) === config.includes("listen gateway"),
    `the steward and gateway blocks render only when asked for (asked for ${JSON.stringify({ steward: Boolean(opts.steward), gateway: Boolean(opts.gateway) })}, rendered ${JSON.stringify({ steward: config.includes("listen steward"), gateway: config.includes("listen gateway") })})`,
  );
  return config;
}
