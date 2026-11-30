import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, ".github", "scripts", "main-red-check.sh");
const TITLE = "[main] nightly verify is red";

const SHIM = `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GH_RECORD, JSON.stringify(args) + "\\n");
if (args[0] === "issue" && args[1] === "list") {
  if (process.env.GH_FAIL_LIST === "1") process.exit(1);
  const nums = JSON.parse(process.env.GH_OPEN || "[]");
  process.stdout.write(nums.join("\\n") + (nums.length ? "\\n" : ""));
}
`;

function run(verifyCmd, { open = [], failList = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mainred-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), SHIM, { mode: 0o755 });
    const record = join(dir, "calls.jsonl");
    const r = spawnSync("bash", [SCRIPT], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: process.env.HOME,
        TMPDIR: dir,
        GH_RECORD: record,
        GH_OPEN: JSON.stringify(open),
        GH_FAIL_LIST: failList ? "1" : "0",
        MAIN_RED_REPO: "o/r",
        MAIN_RED_REF: "HEAD",
        MAIN_RED_VERIFY_CMD: verifyCmd,
      },
    });
    const calls = existsSync(record)
      ? readFileSync(record, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
    return { status: r.status, calls, writes: calls.filter((c) => c[1] !== "list") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("red with no tracker opens exactly one issue carrying the log tail", () => {
  const r = run("echo boom-line; exit 3");
  assert.equal(r.status, 0);
  assert.equal(r.writes.length, 1);
  assert.deepEqual(r.writes[0].slice(0, 2), ["issue", "create"]);
  assert.equal(r.writes[0][r.writes[0].indexOf("--title") + 1], TITLE);
  assert.match(r.writes[0][r.writes[0].indexOf("--body") + 1], /boom-line/);
});

test("red with one open tracker comments and opens nothing", () => {
  const r = run("exit 1", { open: [7] });
  assert.equal(r.writes.length, 1);
  assert.deepEqual(r.writes[0].slice(0, 3), ["issue", "comment", "-R"]);
  assert.ok(r.writes[0].includes("7"));
});

test("red with duplicate trackers closes the extras and comments on the oldest", () => {
  const r = run("exit 1", { open: [7, 9] });
  assert.deepEqual(r.writes.map((c) => c[1] + ":" + c[c.indexOf("-R") + 2]), ["close:9", "comment:7"]);
});

test("green closes every open tracker and creates nothing", () => {
  const r = run("exit 0", { open: [7, 9] });
  assert.deepEqual(r.writes.map((c) => c[1] + ":" + c[c.indexOf("-R") + 2]), ["close:7", "close:9"]);
});

test("green with no tracker writes nothing", () => {
  assert.equal(run("exit 0").writes.length, 0);
});

test("a failed listing never creates a possible duplicate", () => {
  const r = run("exit 1", { failList: true });
  assert.equal(r.status, 0);
  assert.equal(r.writes.length, 0);
});

test("the clean tree carries the host's node_modules, so suites that need installed deps judge main, not the missing install", () => {
  const has = existsSync(join(ROOT, "node_modules"));
  const r = run(has ? "[ -d node_modules ]" : "[ ! -d node_modules ]", { open: [4] });
  assert.equal(r.status, 0);
  assert.equal(r.writes.length, 1);
  assert.equal(r.writes[0][1], "close");
});
