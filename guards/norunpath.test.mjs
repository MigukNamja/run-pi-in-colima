import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TOKEN = new RegExp(["run", "path"].join(""), "i");
const BENIGN = /runPathFiles|overrunPath/g;
const EXEMPT = new Set(["AGENTS.md", "guards/norunpath.test.mjs"]);

const tracked = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\0").filter(Boolean);

test("no tracked path names the removed run-path egress gate", () => {
  assert.deepEqual(tracked.filter((f) => !EXEMPT.has(f) && TOKEN.test(f)), []);
});

test("no tracked file reintroduces the removed run-path egress gate, its env knobs or its verify step", () => {
  const hits = [];
  for (const f of tracked) {
    if (EXEMPT.has(f)) continue;
    let text;
    try { text = readFileSync(join(ROOT, f), "utf8"); } catch { continue; }
    if (text.includes("\0")) continue;
    text.split("\n").forEach((l, i) => { if (TOKEN.test(l.replace(BENIGN, ""))) hits.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(hits, [], "the gate was removed on purpose (AGENTS.md): do not bring it back");
});
