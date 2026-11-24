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

export function createRouter({ handlers, labels = DEFAULT_LABELS }) {
  const allowed = new Set(labels);
  return async function route(scope, method, path, body) {
    if (path === "/v1/report" || path === "/v1/dispatch") {
      if (method !== "POST") return reply(405, { error: "method_not_allowed" });
      const kind = path === "/v1/report" ? "report" : "dispatch";
      return reply(202, (await handlers[kind](scope, body)) ?? { ok: true });
    }
    const labelMatch = LABELS.exec(path);
    if (labelMatch) {
      if (method !== "PUT") return reply(405, { error: "method_not_allowed" });
      if (!ownIssue(scope, labelMatch[1])) return reply(403, { error: "issue_not_in_scope" });
      const refused = checkLabels(body, allowed);
      if (refused) return refused;
      return reply(200, (await handlers.labels(scope, body)) ?? { ok: true });
    }
    const issueMatch = ISSUE.exec(path);
    if (issueMatch) {
      if (method !== "GET") return reply(405, { error: "method_not_allowed" });
      if (!ownIssue(scope, issueMatch[1])) return reply(403, { error: "issue_not_in_scope" });
      return reply(200, await handlers.readIssue(scope, Number(issueMatch[1])));
    }
    return reply(404, { error: "not_found" });
  };
}
