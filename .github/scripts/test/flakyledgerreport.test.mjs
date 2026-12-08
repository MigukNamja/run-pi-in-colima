import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, ".github", "scripts", "flaky-ledger-report.mjs");
const REPO = "MigukNamja/run-pi-in-colima";

const entry = (name, daysAgo) => JSON.stringify({ type: "flaky-test", test: name, runId: "r", step: "npm-test", ts: new Date(new Date().setUTCDate(new Date().getUTCDate() - daysAgo)).toISOString() });

function setup(lines, tickets = []) {
  const dir = mkdtempSync(join(tmpdir(), "flakyledger-"));
  writeFileSync(join(dir, "ledger.ndjson"), lines.join("\n") + "\n");
  writeFileSync(join(dir, "tickets.json"), JSON.stringify(tickets));
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FLAKY_RECORD, JSON.stringify(args) + "\\n");
if (args[0] === "api") {
  const q = decodeURIComponent(args.find((a) => a.startsWith("search/")).split("q=")[1]);
  const want = (q.match(/"(flaky-ledger: [^"]+)"/) || [])[1];
  const all = JSON.parse(fs.readFileSync(process.env.FLAKY_TICKETS, "utf8"));
  process.stdout.write(JSON.stringify([{ items: all.filter((i) => i.body.includes(want)) }]));
  process.exit(0);
}
if (args[0] === "issue") process.exit(0);
process.exit(2);
`, { mode: 0o755 });
  return dir;
}

function run(dir, extra = []) {
  const record = join(dir, "calls.jsonl");
  const r = spawnSync(process.execPath, [SCRIPT, "--repo", REPO, "--ledger", join(dir, "ledger.ndjson"), ...extra], {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FLAKY_RECORD: record, FLAKY_TICKETS: join(dir, "tickets.json") },
  });
  const calls = existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { r, writes: calls.filter((c) => c[0] === "issue") };
}

test("a file with 3 recent entries files one needs-triage ticket carrying the marker", () => {
  const dir = setup([entry("a.test.mjs", 1), entry("a.test.mjs", 2), entry("a.test.mjs", 3)]);
  try {
    const { r, writes } = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].slice(0, 2), ["issue", "create"]);
    assert.equal(writes[0][writes[0].indexOf("--label") + 1], "needs-triage");
    assert.match(writes[0][writes[0].indexOf("--body") + 1], /^flaky-ledger: a\.test\.mjs$/m);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a second run comments on the open ticket instead of filing again", () => {
  const body = "x\n\nflaky-ledger: a.test.mjs\n";
  const dir = setup([entry("a.test.mjs", 1), entry("a.test.mjs", 2), entry("a.test.mjs", 3)], [{ number: 7, state: "open", body }]);
  try {
    const { r, writes } = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].slice(0, 3), ["issue", "comment", "7"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("2 entries, or entries older than 14 days, file nothing", () => {
  const dir = setup([entry("b.test.mjs", 1), entry("b.test.mjs", 2), entry("c.test.mjs", 1), entry("c.test.mjs", 20), entry("c.test.mjs", 30), "not json"]);
  try {
    const { r, writes } = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(writes.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--dry-run announces and writes nothing", () => {
  const dir = setup([entry("a.test.mjs", 1), entry("a.test.mjs", 2), entry("a.test.mjs", 3)]);
  try {
    const { r, writes } = run(dir, ["--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /would file a ticket for a\.test\.mjs/);
    assert.equal(writes.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a missing ledger is empty, not a refusal", () => {
  const dir = setup([]);
  try {
    const r = spawnSync(process.execPath, [SCRIPT, "--repo", REPO, "--ledger", join(dir, "none.ndjson")], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
