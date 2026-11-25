import { VitoProxyError } from "./vitoproxy-shared.mjs";

export const UNBOUND_DEFAULT = "refuse";

const HEADER_TOKEN = /^[A-Za-z0-9-]+$/;

export function normalizeHost(host) {
  return String(host).trim().toLowerCase().replace(/\.$/, "");
}

function parseGrant(raw, index) {
  const at = `grant ${index}`;
  if (!raw || typeof raw !== "object") throw new VitoProxyError(`${at} is not an object`);
  const { name, value, hosts, header, scheme = "" } = raw;
  if (typeof name !== "string" || name === "") throw new VitoProxyError(`${at} has no name`);
  if (typeof value !== "string" || value === "") throw new VitoProxyError(`secret ${name} has no value`);
  if (!Array.isArray(hosts) || hosts.length === 0) throw new VitoProxyError(`secret ${name} has no binding`);
  if (typeof header !== "string" || !HEADER_TOKEN.test(header)) throw new VitoProxyError(`secret ${name} has no usable header`);
  if (typeof scheme !== "string" || /\s/.test(scheme)) throw new VitoProxyError(`secret ${name} has an unusable scheme`);
  const bound = hosts.map((h) => normalizeHost(h));
  if (bound.some((h) => h === "" || h.includes("*"))) throw new VitoProxyError(`secret ${name} binds a wildcard or empty host`);
  return Object.freeze({ name, value, hosts: bound, header: header.toLowerCase(), scheme });
}

export function parseGrants(list) {
  if (!Array.isArray(list)) throw new VitoProxyError("grants must be a list");
  return Object.freeze(list.map(parseGrant));
}

function presented(grant, headers) {
  const got = headers[grant.header];
  if (typeof got !== "string") return false;
  if (grant.scheme === "") return got !== "";
  return got.startsWith(`${grant.scheme} `) && got.length > grant.scheme.length + 1;
}

function injected(grant) {
  return grant.scheme === "" ? grant.value : `${grant.scheme} ${grant.value}`;
}

export function decide(grants, request, unbound = UNBOUND_DEFAULT) {
  const host = normalizeHost(request.host);
  const headers = Object.fromEntries(Object.entries(request.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const bound = grants.filter((g) => g.hosts.includes(host));
  if (bound.length === 0) {
    return unbound === "pass" ? { action: "pass", secret: null } : { action: "refuse", reason: "unbound-host", secret: null };
  }
  const match = bound.find((g) => presented(g, headers));
  if (!match) return { action: "refuse", reason: "wrong-header-or-scheme", secret: bound[0].name };
  return { action: "inject", secret: match.name, header: match.header, value: injected(match) };
}
