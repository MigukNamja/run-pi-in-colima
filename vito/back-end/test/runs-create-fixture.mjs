import { mkdtempSync, readFileSync } from "node:fs";
import { withToken } from "./token-header.mjs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSteward } from "../src/server.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..", "..");
export const REAL_FIXTURES = join(ROOT, "vito", "front-end", "server", "fixtures");

export function recordingSupervisor({ throwOnStart = null, id = "20261109-111111-run01" } = {}) {
  const calls = [];
  return {
    calls,
    activeRunId: null,
    dispose: async () => {},
    cancel: () => {},
    failureFor: () => null,
    startReadiness: () => ({ ok: true }),
    start(task, options = {}) {
      if (throwOnStart) throw throwOnStart;
      calls.push({ task, model: options.model, base: options.base, attachments: options.attachments });
      return id;
    },
  };
}

export function makeSteward(supervisor) {
  return createSteward({
    port: 0,
    runsDir: mkdtempSync(join(tmpdir(), "steward-runs-create-")),
    repoRoot: ROOT,
    fixturesDir: REAL_FIXTURES,
    supervisor,
  });
}

export async function listen(steward) {
  const bound = await steward.listen();
  return `http://127.0.0.1:${bound.port}`;
}

export async function post(base, body, { method = "POST", headers = { "content-type": "application/json" } } = {}) {
  const res = await fetch(`${base}/api/v1/p/workspace/runs`, {
    method,
    headers: await withToken(base, headers),
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const raw = Buffer.from(await res.arrayBuffer());
  return { status: res.status, text: raw.toString("utf8"), body: raw.length ? JSON.parse(raw.toString("utf8")) : null };
}

export const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function stagedBytes(paths) {
  return paths.map((p) => ({ path: p, bytes: readFileSync(p).toString("base64"), name: p.split("/").pop() }));
}
