export const DEFAULT_LABELS = ["agent-working", "agent-blocked", "agent-done", "needs-human"];

const ISSUE = /^\/v1\/issues\/(\d+)$/;
const LABELS = /^\/v1\/issues\/(\d+)\/labels$/;

function reply(status, body) {
  return { status, body };
}

function ownIssue(scope, n) {
  return Number(n) === scope.issue;
}

function checkLabels(body, allowed) {
  const add = body?.add ?? [];
  const remove = body?.remove ?? [];
  const all = [...add, ...remove];
  if (!Array.isArray(add) || !Array.isArray(remove) || all.some((l) => typeof l !== "string")) return reply(400, { error: "invalid" });
  const bad = all.find((l) => !allowed.has(l));
  if (bad !== undefined) return reply(403, { error: "label_not_allowed", label: bad });
  return undefined;
}

const NOT_ALLOWED = reply(405, { error: "method_not_allowed" });
const OUT_OF_SCOPE = reply(403, { error: "issue_not_in_scope" });

async function dispatchReport(path, method, scope, body, handlers) {
  if (method !== "POST") return NOT_ALLOWED;
  const kind = path === "/v1/report" ? "report" : "dispatch";
  return reply(202, (await handlers[kind](scope, body)) ?? { ok: true });
}

async function changeLabels(match, method, scope, body, deps) {
  if (method !== "PUT") return NOT_ALLOWED;
  if (!ownIssue(scope, match[1])) return OUT_OF_SCOPE;
  const refused = checkLabels(body, deps.allowed);
  if (refused) return refused;
  return reply(200, (await deps.handlers.labels(scope, body)) ?? { ok: true });
}

async function readIssue(match, method, scope, handlers) {
  if (method !== "GET") return NOT_ALLOWED;
  if (!ownIssue(scope, match[1])) return OUT_OF_SCOPE;
  return reply(200, await handlers.readIssue(scope, Number(match[1])));
}

export function createRouter({ handlers, labels = DEFAULT_LABELS }) {
  const deps = { handlers, allowed: new Set(labels) };
  return async function route(scope, method, path, body) {
    if (path === "/v1/report" || path === "/v1/dispatch") return dispatchReport(path, method, scope, body, handlers);
    const labelMatch = LABELS.exec(path);
    if (labelMatch) return changeLabels(labelMatch, method, scope, body, deps);
    const issueMatch = ISSUE.exec(path);
    if (issueMatch) return readIssue(issueMatch, method, scope, handlers);
    return reply(404, { error: "not_found" });
  };
}
