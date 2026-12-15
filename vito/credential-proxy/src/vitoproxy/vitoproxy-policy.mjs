import assert from "node:assert/strict";
import { VitoProxyError } from "./vitoproxy-shared.mjs";

export const UNBOUND_DEFAULT = "refuse";

const ALIASES = { Bearer: ["token"] };

const HEADER_TOKEN = /^[A-Za-z0-9-]+$/;

export function normalizeGrantHost(host) {
  assert(typeof host === "string", `normalizeGrantHost folds ${typeof host}, and callers hand it the host a URL, an authority or a grant carries`);
  const out = String(host).trim().toLowerCase().replace(/\.$/, "");
  assert(out === out.trim(), `normalizeGrantHost returned ${JSON.stringify(out)} with whitespace still on it, and a host with whitespace would never match the grant it was bound under`);
  return out;
}

function requireText(value, message) {
  assert(typeof message === "string", `requireText would report ${typeof message}, and every grant field it checks names the grant in its message`);
  assert(message.length > 0, `requireText would report an empty message, and a refusal that names nothing would leave the operator guessing which grant failed`);
  if (typeof value !== "string" || value === "") throw new VitoProxyError(message);
}

function parseHosts(name, hosts) {
  if (!Array.isArray(hosts) || hosts.length === 0) throw new VitoProxyError(`secret ${name} has no binding`);
  const bound = hosts.map((h) => normalizeGrantHost(h));
  if (bound.some((h) => h === "" || h.includes("*"))) throw new VitoProxyError(`secret ${name} binds a wildcard or empty host`);
  assert(bound.length === hosts.length, `parseHosts bound ${bound.length} of ${hosts.length} hosts, and a dropped host would leave a grant bound to fewer hosts than it lists`);
  assert(bound.every((h) => h.length > 0), `parseHosts bound an empty host, and a host that normalises to nothing would never match the grant it sits in`);
  return bound;
}

const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export function normalizeRepo(repo) {
  assert(typeof repo === "string", `normalizeRepo folds ${typeof repo}, and its callers hand it a repo binding or a path's owner and name`);
  const folded = String(repo).trim().toLowerCase();
  assert(folded === folded.trim(), `normalizeRepo folded ${JSON.stringify(folded)} with whitespace still on it, and a repo with whitespace would never match the grant it was bound under`);
  return folded.replace(/\.git$/, "");
}

function parseRepo(name, repo) {
  if (repo === undefined) return null;
  if (typeof repo !== "string" || !REPO.test(repo)) throw new VitoProxyError(`secret ${name} has an unusable repo binding`);
  assert(typeof name === "string", `parseRepo names its grant ${typeof name}, and the refusals above quote it`);
  const out = normalizeRepo(repo);
  assert(out.length > 0, `parseRepo normalized ${JSON.stringify(repo)} to an empty repo, and an empty binding would match no push at all`);
  return out;
}

export function repoOfPath(path) {
  const parts = String(path ?? "").split("?")[0].split("/").filter(Boolean);
  assert(parts.every((p) => p.length > 0), `repoOfPath kept an empty segment, and a path with empty segments would name a repo the grant match cannot compare`);
  const at = parts[0] === "repos" ? 1 : 0;
  if (parts.length < at + 2) return null;
  const out = normalizeRepo(`${parts[at]}/${parts[at + 1]}`);
  assert(out === out.toLowerCase(), `repoOfPath read ${JSON.stringify(path)} as ${out} in a case the grant match cannot see, and the grant match compares repos as strings`);
  return out;
}

function parseGrant(raw, index) {
  if (!raw || typeof raw !== "object") throw new VitoProxyError(`grant ${index} is not an object`);
  const { name, value, hosts, header, scheme = "", repo } = raw;
  requireText(name, `grant ${index} has no name`);
  requireText(value, `secret ${name} has no value`);
  const bound = parseHosts(name, hosts);
  if (typeof header !== "string" || !HEADER_TOKEN.test(header)) throw new VitoProxyError(`secret ${name} has no usable header`);
  if (typeof scheme !== "string" || /\s/.test(scheme)) throw new VitoProxyError(`secret ${name} has an unusable scheme`);
  assert(Number.isInteger(index), `parseGrant parsed grant ${index}, and parseGrants numbers each grant by its place in the list`);
  const grant = Object.freeze({ name, value, hosts: bound, header: header.toLowerCase(), scheme, repo: parseRepo(name, repo) });
  assert(grant.hosts.length === bound.length, `parseGrant froze ${name} with ${grant.hosts.length} of ${bound.length} bound hosts, and a grant that dropped one would leave it bound to fewer hosts than it lists`);
  return grant;
}

export function parseGrants(list) {
  if (!Array.isArray(list)) throw new VitoProxyError("grants must be a list");
  const grants = Object.freeze(list.map(parseGrant));
  assert(grants.length === list.length, `parseGrants parsed ${grants.length} of ${list.length} grants, and a dropped grant would serve a run without a secret it was given`);
  assert(grants.every((g) => typeof g === "object"), `parseGrants kept ${grants.filter((g) => typeof g !== "object").length} entries that are not grants, and a non-grant entry would break the match that reads every grant`);
  return grants;
}

function presented(grant, headers) {
  assert(typeof grant.header === "string", `presented looks for ${typeof grant.header}, and every grant decide matches carries the header name it injects under`);
  assert(typeof headers === "object", `presented looks in ${typeof headers}, and decide hands it the request's headers lowercased into an object`);
  const got = headers[grant.header];
  if (typeof got !== "string") return false;
  if (grant.scheme === "") return got !== "";
  return [grant.scheme, ...(ALIASES[grant.scheme] ?? [])].some((s) => got.startsWith(`${s} `) && got.length > s.length + 1);
}

function injected(grant) {
  assert(typeof grant.value === "string", `injected would present ${typeof grant.value}, and every grant decide injects carries the secret's value`);
  const out = grant.scheme === "" ? grant.value : `${grant.scheme} ${grant.value}`;
  assert(out.length > 0, `injected presented an empty value, and a grant that injects nothing would leave the upstream seeing a blank credential`);
  return out;
}

export function decide(grants, request, unbound = UNBOUND_DEFAULT) {
  assert(Array.isArray(grants), `decide matches ${typeof grants}, and forward hands it the grants of this run`);
  assert(typeof request.host === "string", `decide matches host ${typeof request.host}, and every caller passes the host the request reached`);
  const host = normalizeGrantHost(request.host);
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
