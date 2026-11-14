/**
 * Seam: vito/back-end/README.md (## Interface) ↔ vito/back-end/src/server.mjs.
 * The steward's route table is a published contract: the cockpit's /api/v1
 * adapter and the internal /api/vito table both live in this pin, which derives
 * both directions — every row in the README's Interface table is a route the
 * router answers with that method, and every route the router answers appears
 * in the table — so a new surface without a documented row, or a row whose
 * method the router refuses, fails here rather than in a browser.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";
import { createSteward } from "../src/server.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const README = join(ROOT, "README.md");
const SOURCE = join(ROOT, "src", "server.mjs");
const PARAM = ":param";
const RUN_ID = "0123456789abcdef0123456789abcdef";

function interfaceRows() {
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

function shape(path) {
  return path.replace(/:[A-Za-z_][A-Za-z0-9_]*/g, PARAM);
}

function normalise(pattern) {
  return pattern
    .replaceAll("\\/", "/")
    .replace(/\(\[\^\/\]\+\)/g, PARAM)
    .replace(/:[A-Za-z_][A-Za-z0-9_]*/g, PARAM)
    .replace(/^\^/, "")
    .replace(/\$$/, "");
}

function liveShapes() {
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

function documentedKeys(behaviour) {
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

function runsDir() {
  const dir = mkdtempSync(join(tmpdir(), "steward-pin-"));
  mkdirSync(join(dir, RUN_ID), { recursive: true });
  writeFileSync(
    join(dir, RUN_ID, "record.json"),
    JSON.stringify({ id: RUN_ID, status: "failed", task: "pinned task", createdAt: "2026-01-01T00:00:00Z" }),
  );
  return dir;
}

const ROWS = interfaceRows();

let steward;
let bound;

before(async () => {
  steward = createSteward({ port: 0, host: "127.0.0.1", runsDir: runsDir() });
  bound = await steward.listen();
});

after(async () => {
  if (steward) await steward.close();
});

function request(port, method, path, body) {
  return new Promise((resolveRequest, rejectRequest) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolveRequest({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on("error", rejectRequest);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function concrete(path) {
  return path.replace(":id", RUN_ID);
}

function assertRowServed(response, row) {
  assert.notEqual(response.status, 405, `${row.method} ${row.path} is documented but the router refuses that method`);
  assert.ok(
    response.status !== 404 || !response.body.includes("no steward surface"),
    `${row.method} ${row.path} is documented but the router does not serve it: ${response.body}`,
  );
  assert.ok(response.status < 500, `${row.method} ${row.path} answered ${response.status}: ${response.body}`);
}

function documentedRow(path, method = "GET") {
  const row = ROWS.find((candidate) => candidate.path === path && candidate.method === method);
  assert.ok(row, `the Interface table must document ${method} ${path}`);
  return row;
}

ROWS.forEach((row) => {
  test(`the documented row ${row.method} ${row.path} is a route the router answers`, async () => {
    const response = await request(bound.port, row.method, concrete(row.path), row.method === "POST" && !row.path.includes("/cancel") ? "{}" : undefined);
    assertRowServed(response, row);
  });
});

test("the health row's keys reach the response", async () => {
  const row = documentedRow("/api/vito/health");
  const response = await request(bound.port, row.method, concrete(row.path));
  const parsed = JSON.parse(response.body);
  const promised = documentedKeys(row.behaviour);
  assert.deepEqual(promised, ["ok", "runsDir", "steward", "activeRunId"], `the health row's behaviour cell must read as the keys it promises: ${row.behaviour}`);
  for (const key of promised) assert.ok(key in parsed, `the health row promises "${key}" and the response omits it: ${response.body}`);
});

test("the runs row answers projected rows for the seeded record", async () => {
  const row = documentedRow("/api/vito/runs");
  const response = await request(bound.port, row.method, concrete(row.path));
  const parsed = JSON.parse(response.body);
  assert.ok(Array.isArray(parsed) && parsed.some((run) => run.id === RUN_ID), "the runs row promises projected rows for every record");
});

test("every route the router answers appears in the Interface table — a new surface without a row fails here", () => {
  const documented = new Set(ROWS.map((row) => shape(row.path)));
  const live = liveShapes();
  for (const route of live) {
    assert.ok(documented.has(route), `vito/back-end/src/server.mjs serves ${route}, which vito/back-end/README.md's Interface table never documents`);
  }
  for (const route of documented) {
    assert.ok(live.has(route), `vito/back-end/README.md documents ${route}, which vito/back-end/src/server.mjs never routes`);
  }
});

ROWS.forEach((row) => {
  test(`${row.path} documents only ${row.method}, so PUT must be refused`, async () => {
    const wrong = "PUT";
    const response = await request(bound.port, wrong, concrete(row.path));
    assert.equal(response.status, 405, `${row.path} documents only ${row.method}, so ${wrong} must be 405, got ${response.status}: ${response.body}`);
  });
});
