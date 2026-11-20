import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, ".github", "scripts", "growth-audit.sh");
const WORKFLOW = join(ROOT, ".github", "workflows", "growth-audit.yml");

const leaf = (n) => `l${n}_run() {\n  :\n}\n`;
const hub = (n) => `hub_run() {\n${Array.from({ length: n }, (_, i) => `  l${i}_run\n`).join("")}  :\n}\n`;

function makeRepo(oldCalls, newCalls) {
  const dir = mkdtempSync(join(tmpdir(), "growth-"));
  const git = (env, ...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", ...env } });
    assert.equal(r.status, 0, r.stderr);
  };
  git({}, "init", "-q", "-b", "main");
  mkdirSync(join(dir, "bin"));
  for (let i = 0; i < 8; i++) writeFileSync(join(dir, "bin", `l${i}.sh`), leaf(i));
  writeFileSync(join(dir, "bin", "hub.sh"), hub(oldCalls));
  git({}, "add", "-A");
  const old = "2020-01-01T00:00:00Z";
  git({ GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old }, "commit", "-qm", "old");
  writeFileSync(join(dir, "bin", "hub.sh"), hub(newCalls));
  git({}, "commit", "-aq", "--allow-empty", "-m", "new");
  return dir;
}

function stubGh(dir, existing) {
  const bin = join(dir, "stub");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GH_RECORD, JSON.stringify(args) + "\\n");
if (args[0] === "issue" && args[1] === "list") process.stdout.write(process.env.GH_EXISTING + "\\n");
`);
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
}

function audit(oldCalls, newCalls, existing = "") {
  const dir = makeRepo(oldCalls, newCalls);
  const bin = stubGh(dir);
  const record = join(dir, "gh-calls.jsonl");
  const r = spawnSync("bash", [SCRIPT], { encoding: "utf8", env: { ...process.env, GROWTH_ROOT: dir, GH_RECORD: record, GH_EXISTING: existing, PATH: `${bin}:${process.env.PATH}` } });
  const calls = existsSync(record) ? readFileSync(record, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  rmSync(dir, { recursive: true, force: true });
  return { r, calls };
}

test("a module whose Ce rose by 3 files one issue in the queue", () => {
  const { r, calls } = audit(1, 5);
  assert.equal(r.status, 0, r.stderr);
  const created = calls.filter((c) => c[1] === "create");
  assert.equal(created.length, 1);
  assert.ok(created[0].includes("fan-out growth: hub") && created[0].includes("ready-for-agent"));
});

test("a flagged module with a standing issue is commented on, never duplicated", () => {
  const { r, calls } = audit(1, 5, "412");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(calls.filter((c) => c[1] === "create").length, 0);
  assert.deepEqual(calls.filter((c) => c[1] === "comment").map((c) => c[2]), ["412"]);
});

test("a clean week is silent: no tracker call at all", () => {
  const { r, calls } = audit(4, 4);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(calls, []);
});

test("the workflow runs weekly and on dispatch, and runs the audit script", () => {
  const text = readFileSync(WORKFLOW, "utf8");
  assert.match(text, /schedule:\s+- cron:/);
  assert.match(text, /workflow_dispatch:/);
  assert.match(text, /fetch-depth: 0/);
  assert.match(text, /bash \.github\/scripts\/growth-audit\.sh/);
});
