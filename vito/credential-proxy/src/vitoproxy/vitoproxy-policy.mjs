import { VitoProxyError } from "./vitoproxy-shared.mjs";

export const UNBOUND_DEFAULT = "refuse";

const ALIASES = { Bearer: ["token"] };

const HEADER_TOKEN = /^[A-Za-z0-9-]+$/;

export function normalizeHost(host) {
  return String(host).trim().toLowerCase().replace(/\.$/, "");
}

function requireText(value, message) {
  if (typeof value !== "string" || value === "") throw new VitoProxyError(message);
}

function parseHosts(name, hosts) {
  if (!Array.isArray(hosts) || hosts.length === 0) throw new VitoProxyError(`secret ${name} has no binding`);
  const bound = hosts.map((h) => normalizeHost(h));
  if (bound.some((h) => h === "" || h.includes("*"))) throw new VitoProxyError(`secret ${name} binds a wildcard or empty host`);
  return bound;
}

const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export function normalizeRepo(repo) {
  return String(repo).trim().toLowerCase().replace(/\.git$/, "");
}

function parseRepo(name, repo) {
  if (repo === undefined) return null;
  if (typeof repo !== "string" || !REPO.test(repo)) throw new VitoProxyError(`secret ${name} has an unusable repo binding`);
  return normalizeRepo(repo);
}

export function repoOfPath(path) {
  const parts = String(path ?? "").split("?")[0].split("/").filter(Boolean);
  const at = parts[0] === "repos" ? 1 : 0;
  if (parts.length < at + 2) return null;
  return normalizeRepo(`${parts[at]}/${parts[at + 1]}`);
}

function parseGrant(raw, index) {
  if (!raw || typeof raw !== "object") throw new VitoProxyError(`grant ${index} is not an object`);
  const { name, value, hosts, header, scheme = "", repo } = raw;
  requireText(name, `grant ${index} has no name`);
  requireText(value, `secret ${name} has no value`);
  const bound = parseHosts(name, hosts);
  if (typeof header !== "string" || !HEADER_TOKEN.test(header)) throw new VitoProxyError(`secret ${name} has no usable header`);
  if (typeof scheme !== "string" || /\s/.test(scheme)) throw new VitoProxyError(`secret ${name} has an unusable scheme`);
  return Object.freeze({ name, value, hosts: bound, header: header.toLowerCase(), scheme, repo: parseRepo(name, repo) });
}

export function parseGrants(list) {
  if (!Array.isArray(list)) throw new VitoProxyError("grants must be a list");
  return Object.freeze(list.map(parseGrant));
}

function presented(grant, headers) {
  const got = headers[grant.header];
  if (typeof got !== "string") return false;
  if (grant.scheme === "") return got !== "";
  return [grant.scheme, ...(ALIASES[grant.scheme] ?? [])].some((s) => got.startsWith(`${s} `) && got.length > s.length + 1);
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
  const asked = repoOfPath(request.path);
  const eligible = bound.filter((g) => g.repo === null || g.repo === asked);
  if (eligible.length === 0) return { action: "refuse", reason: "unbound-repo", secret: null };
  const match = eligible.find((g) => presented(g, headers));
  if (!match) return { action: "refuse", reason: "wrong-header-or-scheme", secret: eligible[0].name };
  return { action: "inject", secret: match.name, header: match.header, value: injected(match) };
}
