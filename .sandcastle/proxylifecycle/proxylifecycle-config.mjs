import { ProxyConfigError, isLocalUpstream } from "./proxylifecycle-shared.mjs";
import { githubConfigLines } from "./proxylifecycle-github.mjs";
import { npmConfigLines } from "./proxylifecycle-npm.mjs";

const ALLOWED_POST_PATHS = ["/v1/chat/completions", "/v1/completions", "/v1/messages"];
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

function listenerUpstream(name, entry) {
  const upstream = new URL(entry.upstream);
  if (upstream.protocol !== "https:" && upstream.protocol !== "http:") {
    throw new ProxyConfigError(`provider '${name}' upstream must be an http:// or https:// URL (got '${upstream.protocol}')`);
  }
  return upstream;
}

function listenerAuth(name, entry, keys) {
  if (!entry.apiKeyEnv) return null;
  const value = keys?.[entry.apiKeyEnv];
  if (!value || !String(value).trim()) {
    throw new ProxyConfigError(`provider '${name}' needs a non-empty ${entry.apiKeyEnv} in the provider key file — re-run bin/migrate-proxy-stage1.sh`);
  }
  return entry.apiKeyEnv;
}

function listenerPlan(name, entry, keys) {
  const upstream = listenerUpstream(name, entry);
  const tls = upstream.protocol === "https:";
  return {
    name,
    port: entry.port,
    listenName: `p_${name.replace(/[^A-Za-z0-9_-]/g, "_")}`,
    upstream,
    tls,
    upstreamPort: upstream.port || (tls ? "443" : "80"),
    hostHeaderValue: upstream.port ? `${upstream.hostname}:${upstream.port}` : upstream.hostname,
    getPaths: isLocalUpstream(entry.upstream) ? [...ALLOWED_GET_PATHS, ...ALLOWED_GET_PATHS_LOCAL] : ALLOWED_GET_PATHS,
    apiKeyEnv: listenerAuth(name, entry, keys),
  };
}

function renderListenerAuthLines(lines, plan) {
  if (!plan.apiKeyEnv) {
    lines.push("  http-request del-header Authorization");
    lines.push("  http-request del-header x-api-key");
    return;
  }
  lines.push(`  http-request set-header Authorization "Bearer \${${plan.apiKeyEnv}}"`);
  lines.push("  http-request del-header x-api-key");
}

function renderServerLine(plan) {
  const target = `${plan.upstream.hostname}:${plan.upstreamPort}`;
  if (!plan.tls) return `  server upstream ${target}`;
  return `  server upstream ${target} ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni str(${plan.upstream.hostname})`;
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
    `  http-request deny deny_status 403 if METH_POST ${ALLOWED_POST_PATHS.map((p) => `!{ path_reg ^${p}$ }`).join(" ")}`,
    `  http-request deny deny_status 403 if METH_GET ${plan.getPaths.map((p) => `!{ path_reg ^${p}$ }`).join(" ")}`,
    "  http-request del-header X-Forwarded- -m beg",
    "  http-request del-header Forwarded",
    `  http-request set-header Host ${plan.hostHeaderValue}`,
  ];
  renderListenerAuthLines(lines, plan);
  lines.push(renderServerLine(plan));
  return lines;
}

const IPV4_CIDR = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;

export function stewardConfigLines(subnet) {
  if (!IPV4_CIDR.test(String(subnet))) throw new ProxyConfigError(`the steward listener needs the run network's IPv4 subnet to refuse other sources (got '${subnet}')`);
  return [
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
}

export function gatewayConfigLines(subnet, upstreamPort) {
  if (!IPV4_CIDR.test(String(subnet))) throw new ProxyConfigError(`the gateway listener needs the run network's IPv4 subnet to refuse other sources (got '${subnet}')`);
  if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) throw new ProxyConfigError(`the gateway listener needs the agent gateway's port (got '${upstreamPort}')`);
  return [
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
}

export function haproxyConfig(store, keys, opts = {}) {
  const plans = Object.entries(store.providers).map(([name, entry]) => listenerPlan(name, entry, keys));
  const lines = [...CONFIG_HEADER_LINES];
  for (const plan of plans) lines.push(...renderListenerLines(plan));
  if (opts.github) lines.push(...githubConfigLines(opts.github, keys));
  if (opts.npm) lines.push(...npmConfigLines(opts.npm));
  if (opts.steward) lines.push(...stewardConfigLines(opts.stewardSubnet));
  if (opts.gateway) lines.push(...gatewayConfigLines(opts.gatewaySubnet, opts.gateway.port));
  lines.push("");
  return lines.join("\n");
}
