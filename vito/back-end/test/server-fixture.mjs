import { withToken } from "./token-header.mjs";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";
import { createSteward } from "../src/server.mjs";
import { Supervisor } from "../src/supervisor.mjs";

const REAL_FIXTURES = resolve(import.meta.dirname, "..", "..", "..", "vito", "front-end", "server", "fixtures");

const FAKE_CHILD = `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const flagIndex = process.argv.indexOf("--run-id");
const id = flagIndex >= 0 ? process.argv[flagIndex + 1] : "unknown";
const taskIndex = flagIndex > 0 ? flagIndex - 1 : 1;
const task = process.argv[taskIndex];
const runsDir = process.env.FAKE_RUNS_DIR;
const mode = process.env.FAKE_MODE ?? "ok";
if (mode === "fail") { console.error("boom: orchestrator exploded"); process.exit(3); }
mkdirSync(join(runsDir, id), { recursive: true });
writeFileSync(join(runsDir, id, "record.json"), JSON.stringify({ id, status: "running", task, createdAt: new Date().toISOString() }));
writeFileSync(join(runsDir, id, "argv.json"), JSON.stringify(process.argv.slice(2)));
console.log("fake child up for " + id);
if (mode === "hang") setInterval(() => {}, 1000);
process.on("SIGTERM", () => process.exit(0));
`;

export function sink() {
  let text = "";
  return { write: (s) => (text += s), get text() { return text; } };
}

export async function waitFor(predicate, what) {
  for (let i = 0; i < 600; i++) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

export function makeSteward({ mode = "ok", preflight = null, runsDir = null, sidecarHost = null } = {}) {
  const runs = runsDir ?? mkdtempSync(join(tmpdir(), "steward-srv-"));
  const dir = mkdtempSync(join(tmpdir(), "steward-srv-bin-"));
  const fakeChild = join(dir, "fake-child.mjs");
  writeFileSync(fakeChild, FAKE_CHILD);
  const supervisor = new Supervisor({
    runsDir: runs,
    spawnOnePath: fakeChild,
    repoRoot: runs,
    command: process.execPath,
    preflight: preflight ?? (() => {}),
    env: { ...process.env, FAKE_RUNS_DIR: runs, FAKE_MODE: mode },
    out: sink(),
    err: sink(),
  });
  return createSteward({ port: 0, runsDir: runs, repoRoot: runs, fixturesDir: REAL_FIXTURES, supervisor, sidecarHost });
}

export function seedRecord(runsDir, id, status, extra = {}) {
  mkdirSync(join(runsDir, id), { recursive: true });
  writeFileSync(
    join(runsDir, id, "record.json"),
    JSON.stringify({ id, status, task: "seeded task", createdAt: "2026-11-09T10:00:00Z", ...extra }),
  );
}

export function seedEvents(runsDir, id, seqs) {
  mkdirSync(join(runsDir, id), { recursive: true });
  writeFileSync(join(runsDir, id, "events.ndjson"), seqs.map((seq) => `{"seq":${seq},"line":"event ${seq}"}\n`).join(""));
}

export async function request(port, method, path, { headers = {}, body, token = true, host = "127.0.0.1" } = {}) {
  const sent = method === "GET" || !token ? headers : await withToken(`http://127.0.0.1:${port}`, headers);
  return new Promise((resolveRequest, rejectRequest) => {
    const req = http.request({ host, port, method, path, headers: sent }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolveRequest({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", rejectRequest);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export function sseCollect(port, path, { headers = {}, until = null, durationMs = 0, timeoutMs = 5000 } = {}) {
  return new Promise((resolveSse, rejectSse) => {
    let text = "";
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveSse(text);
    };
    const timer = setTimeout(() => {
      if (until) {
        rejectSse(new Error(`sse timed out; collected so far: ${text.slice(0, 400)}`));
        settled = true;
        req.destroy();
      } else {
        req.destroy();
        finish();
      }
    }, until ? timeoutMs : durationMs);
    const req = http.get({ host: "127.0.0.1", port, path, headers }, (res) => {
      res.on("data", (chunk) => {
        text += chunk;
        if (until && until(text)) {
          req.destroy();
          finish();
        }
      });
      res.on("end", finish);
      res.on("aborted", finish);
      res.on("error", finish);
    });
    req.on("error", finish);
  });
}
