import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { withToken } from "./token-header.mjs";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSteward } from "../src/server.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..", "..");
export const REAL_FIXTURES = join(ROOT, "vito", "front-end", "server", "fixtures");
export const INDEX = JSON.parse(readFileSync(join(REAL_FIXTURES, "index.json"), "utf8"));

export function stubSupervisor() {
  return { activeRunId: null, dispose: async () => {}, cancel: () => {}, failureFor: () => null, startReadiness: () => ({ ok: true }), start: () => "20261109-090909-stub1" };
}

export function makeSteward({ fixturesDir = REAL_FIXTURES, unmatchedLog = null, runsDir = null, supervisor = stubSupervisor() } = {}) {
  const runs = runsDir ?? mkdtempSync(join(tmpdir(), "steward-cockpit-"));
  return createSteward({
    port: 0,
    runsDir: runs,
    repoRoot: ROOT,
    fixturesDir,
    unmatchedLog,
    supervisor,
  });
}

export async function listen(steward) {
  const bound = await steward.listen();
  return `http://127.0.0.1:${bound.port}`;
}

export async function get(base, path, { method = "GET", headers = {}, body } = {}) {
  const sent = method === "GET" ? headers : await withToken(base, headers);
  const res = await fetch(`${base}${path}`, { method, headers: sent, body });
  const raw = Buffer.from(await res.arrayBuffer());
  return { status: res.status, raw, text: raw.toString("utf8"), headers: res.headers };
}

export function seedRun(runsDir, id, record) {
  mkdirSync(join(runsDir, id), { recursive: true });
  writeFileSync(join(runsDir, id, "record.json"), JSON.stringify(record));
}

export async function stewardWithRuns() {
  const runs = mkdtempSync(join(tmpdir(), "cockpit-runs-"));
  const steward = makeSteward({ runsDir: runs });
  return { runs, steward };
}

export const PROJECTION_ID = "20261109-101010-abc123";

function projectedRunRecord() {
  return {
    id: PROJECTION_ID,
    status: "running",
    task: "ship the cockpit\nsecond line",
    createdAt: "2026-11-09T10:10:10.000Z",
    startedAt: "2026-11-09T10:10:11.000Z",
    branch: "vito/20261109-101010-abc123",
    baseBranch: "main",
    model: "greenpt/glm-5.3-flash",
    worktree: "/tmp/vito-worktrees/20261109-101010-abc123",
    container: { name: "vito-20261109-101010-abc123" },
    attachments: [{ name: "shot.png", bytes: 3, mediaType: "image/png" }],
  };
}

export async function stewardWithProjectedRun() {
  const { runs, steward } = await stewardWithRuns();
  seedRun(runs, PROJECTION_ID, projectedRunRecord());
  return { runs, steward };
}

async function projectedRun() {
  const { runs, steward } = await stewardWithProjectedRun();
  try {
    const base = await listen(steward);
    const res = await get(base, `/api/v1/runs/${PROJECTION_ID}`);
    assert.equal(res.status, 200);
    return { runs, steward, body: JSON.parse(res.text) };
  } catch (e) {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
    throw e;
  }
}

export async function withProjectedRun(fn) {
  const { runs, steward, body } = await projectedRun();
  try {
    return await fn(body);
  } finally {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
  }
}

export function fakeWritable() {
  const chunks = [];
  return {
    chunks,
    headers: null,
    ended: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    write(chunk) {
      chunks.push(chunk);
      return true;
    },
    end(chunk) {
      if (chunk) chunks.push(chunk);
      this.ended = true;
    },
    on() {},
  };
}
