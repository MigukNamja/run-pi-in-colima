import { withToken } from "./token-header.mjs";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { createSteward } from "../src/server.mjs";

export const ROOT = resolve(import.meta.dirname, "..");
export const README = join(ROOT, "README.md");
export const SOURCE = join(ROOT, "src", "server.mjs");
export const PARAM = ":param";
export const RUN_ID = "0123456789abcdef0123456789abcdef";

export function interfaceRows() {
  const text = readFileSync(README, "utf8");
  const start = text.indexOf("## Interface");
  assert.ok(start > 0, "vito/back-end/README.md must carry a '## Interface' section");
  const end = text.indexOf("\n## ", start + 1);
  const section = text.slice(start, end > start ? end : text.length);
  const rows = [];
  for (const line of section.split("\n")) {
    if (!line.startsWith("| `")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 3) continue;
    const path = cells[0].replaceAll("`", "");
    if (!path.startsWith("/api/vito/")) continue;
    rows.push({ path, method: cells[1].replaceAll("`", "").toUpperCase(), behaviour: cells[2] });
  }
  assert.ok(rows.length >= 5, `the Interface table must document the steward's routes, found ${rows.length}`);
  return rows;
}

export function shape(path) {
  return path.replace(/:[A-Za-z_][A-Za-z0-9_]*/g, PARAM);
}

export function normalise(pattern) {
  return pattern
    .replaceAll("\\/", "/")
    .replace(/\(\[\^\/\]\+\)/g, PARAM)
    .replace(/:[A-Za-z_][A-Za-z0-9_]*/g, PARAM)
    .replace(/^\^/, "")
    .replace(/\$$/, "");
}

export function liveShapes() {
  const source = readFileSync(SOURCE, "utf8");
  const shapes = new Set();
  for (const match of source.matchAll(/"(\/api\/vito\/[^"]*)"/g)) {
    if (match[1].endsWith("/")) continue;
    shapes.add(normalise(match[1]));
  }
  const route = source.match(/const RUN_ROUTE = \/(.+)\/;/);
  assert.ok(route, "vito/back-end/src/server.mjs must declare RUN_ROUTE — the pin derives the run surface from it");
  const pattern = normalise(route[1]);
  const optional = pattern.match(/\((\/[a-z]+(?:\|\/[a-z]+)*)\)\?/);
  assert.ok(optional, `RUN_ROUTE no longer carries the optional action group this pin understands: ${route[1]}`);
  const base = pattern.replace(/\((\/[a-z]+(?:\|\/[a-z]+)*)\)\?/, "");
  shapes.add(base);
  for (const action of optional[1].split("|")) shapes.add(`${base}${action}`);
  return shapes;
}

export function documentedKeys(behaviour) {
  const cell = behaviour.replaceAll("`", "");
  const json = cell.slice(cell.indexOf("{"), cell.lastIndexOf("}") + 1).replace(/([A-Za-z_][A-Za-z0-9_]*)(\s*:)?/g, (match, key, colon) => (colon ? `"${key}"${colon}` : `"${key}":null`));
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new Error(`the Interface table's behaviour cell is not a readable key shape: ${behaviour} (${e.message})`);
  }
  return Object.keys(parsed);
}

export function runsDir() {
  const dir = mkdtempSync(join(tmpdir(), "steward-pin-"));
  mkdirSync(join(dir, RUN_ID), { recursive: true });
  writeFileSync(
    join(dir, RUN_ID, "record.json"),
    JSON.stringify({ id: RUN_ID, status: "failed", task: "pinned task", createdAt: "2026-01-01T00:00:00Z" }),
  );
  return dir;
}

export async function request(port, method, path, body) {
  const tokenHeaders = method === "GET" ? {} : await withToken(`http://127.0.0.1:${port}`);
  return new Promise((resolveRequest, rejectRequest) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...tokenHeaders } }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolveRequest({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on("error", rejectRequest);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export function concrete(path) {
  return path.replace(":id", RUN_ID);
}

export function assertRowServed(response, row) {
  assert.notEqual(response.status, 405, `${row.method} ${row.path} is documented but the router refuses that method`);
  assert.ok(
    response.status !== 404 || !response.body.includes("no steward surface"),
    `${row.method} ${row.path} is documented but the router does not serve it: ${response.body}`,
  );
  assert.ok(response.status < 500, `${row.method} ${row.path} answered ${response.status}: ${response.body}`);
}

export function documentedRow(path, method = "GET") {
  const row = ROWS.find((candidate) => candidate.path === path && candidate.method === method);
  assert.ok(row, `the Interface table must document ${method} ${path}`);
  return row;
}

export async function startPinnedSteward() {
  const steward = createSteward({ port: 0, host: "127.0.0.1", runsDir: runsDir() });
  const bound = await steward.listen();
  return { steward, bound };
}

export const ROWS = interfaceRows();
