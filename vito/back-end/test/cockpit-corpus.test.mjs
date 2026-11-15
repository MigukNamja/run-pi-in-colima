import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COCKPIT_FIXTURE_ALLOWLIST, CockpitCorpusError, loadFixtureTable } from "../src/cockpit-corpus.mjs";
import { INDEX, REAL_FIXTURES } from "./cockpit-fixture.mjs";

test("#516 the allowlist is authority: every named fixture is a GET row of index.json and nothing else is served", () => {
  const table = loadFixtureTable(REAL_FIXTURES);
  const indexRows = new Map();
  for (const f of INDEX.fixtures) {
    const key = `${f.method} ${f.path}`;
    if (!indexRows.has(key)) indexRows.set(key, f.file);
  }
  assert.equal(table.size, COCKPIT_FIXTURE_ALLOWLIST.length);
  for (const [key, row] of table) {
    assert.equal(indexRows.get(key), row.file, `table row '${key}' must carry the index's own file`);
  }
  const tableFiles = new Set([...table.values()].map((row) => row.file));
  for (const [key, file] of indexRows) {
    if (!tableFiles.has(file)) {
      assert.ok(!table.has(key), `a fixture outside the allowlist must not be served: ${key}`);
    }
  }
  const indexGetCount = INDEX.fixtures.filter((f) => f.method === "GET").length;
  assert.ok(indexGetCount > table.size, `the corpus has unallowlisted GETs (${indexGetCount} GET rows vs ${table.size} served)`);
});

test("#516 an allowlist name the corpus lacks fails the steward loudly, at load", () => {
  assert.throws(() => loadFixtureTable(REAL_FIXTURES, ["GET_v1_not_in_corpus.json"]), CockpitCorpusError, /allowlist and the corpus disagree/);
  const empty = mkdtempSync(join(tmpdir(), "cockpit-corpus-"));
  try {
    assert.throws(() => loadFixtureTable(empty), CockpitCorpusError, /unreadable/);
    writeFileSync(join(empty, "index.json"), JSON.stringify({ fixtures: [{ method: "GET", path: "/x", status: 200, file: "api/GET_v1_x.json" }] }));
    assert.throws(() => loadFixtureTable(empty, ["GET_v1_x.json"]), CockpitCorpusError, /missing/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("#516 the allowlist boots against the real corpus with every file present on disk", () => {
  const files = new Set(readdirSync(REAL_FIXTURES, { recursive: true, encoding: "utf-8" }));
  for (const file of COCKPIT_FIXTURE_ALLOWLIST) {
    assert.ok(files.has(`api/${file}`), `${file} must exist under fixtures/api/`);
  }
});
