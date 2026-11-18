/**
 * Seam: the comment gate's CLI surface — the scope subcommand's language
 * resolution and the usage/refusal exits (part of the
 * comment-gate/src/nocomments.mjs spec family).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { TOOL, ROOT } from "./lib/gate-harness.mjs";

/** ----- scope ----- */
test("scope: language resolution honors the single-owner exclusion list", () => {
  const r = spawnSync(process.execPath, [TOOL, "scope"], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 0);
  const lines = r.stdout.split("\n").filter(Boolean);
  const map = new Map(lines.map((l) => [l.split("\t")[1], l.split("\t")[0]]));
  assert.ok(map.get("comment-gate/src/nocomments.mjs") === "js", "the tool itself is in scope");
  assert.ok(![...map.keys()].some((p) => p.endsWith(".md") || p.endsWith(".json")), "docs/data excluded");
  assert.ok(![...map.keys()].some((p) => p.startsWith("test/golden/") || p.startsWith("harness/fixtures/")), "golden/fixtures excluded");
  assert.ok(![...map.keys()].some((p) => /(^|\/)\.env/.test(p)), ".env* excluded");
  assert.ok([...map.keys()].some((p) => p.endsWith(".tpl") || p.includes(".tpl")), "templates stay in scope");
});

test("usage: check with no mode and no files exits 2", () => {
  const r = spawnSync(process.execPath, [TOOL, "check"], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 2);
});

test("usage: fix with no files and no --all refuses to guess (exit 2)", () => {
  const r = spawnSync(process.execPath, [TOOL, "fix"], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 2, `tool said:\n${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /refusing to guess/);
});
