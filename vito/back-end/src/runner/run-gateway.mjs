import { appendFileSync } from "node:fs";
import { join } from "node:path";

function refused(status, error) {
  return Object.assign(new Error(error), { status });
}

export function runGatewayHandlers({ runId, task, runDir, now = () => new Date() }) {
  const note = (kind, body) => appendFileSync(join(runDir, "gateway.ndjson"), `${JSON.stringify({ at: now().toISOString(), kind, body })}\n`);
  return {
    readIssue: async (_scope, number) => ({ number, title: task, body: task }),
    labels: async (_scope, body) => (note("labels", body), { ok: true }),
    report: async (_scope, body) => (note("report", body), { ok: true }),
    dispatch: async () => {
      throw refused(501, "dispatch_not_available");
    },
  };
}
