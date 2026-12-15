import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { citationCount, judgeScope, trackedMarkdown } from "../../../.github/scripts/docscopegate.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const GATE = join(ROOT, ".github", "scripts", "docscopegate.mjs");
const scope = JSON.parse(readFileSync(join(ROOT, ".github", "scripts", "doc-scope.json"), "utf8"));

test("every listed path is a tracked .md", () => {
  const tracked = new Set(trackedMarkdown(ROOT));
  const gone = scope.paths.filter((p) => !tracked.has(p));
  assert.deepEqual(gone, []);
});

test("every tracked .md is listed", () => {
  const listed = new Set(scope.paths);
  const unlisted = trackedMarkdown(ROOT).filter((p) => !listed.has(p));
  assert.deepEqual(unlisted, []);
});

test("the citation ceiling only shrinks: the live count equals adrCitations", () => {
  const live = citationCount(ROOT);
  assert.ok(live <= scope.adrCitations, `${live} citations exceed the ceiling ${scope.adrCitations}`);
  assert.equal(live, scope.adrCitations, `lower adrCitations in .github/scripts/doc-scope.json to ${live}`);
});

test("the gate passes on the tree as it stands", () => {
  const r = spawnSync("node", [GATE], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("judge refuses an unlisted document, naming the path", () => {
  const f = judgeScope({ paths: ["a.md"], adrCitations: 5 }, ["a.md", "docs/probe.md"], 5);
  assert.equal(f.length, 1);
  assert.match(f[0], /docs\/probe\.md/);
});

test("judge refuses an unlisted decision record with its own message", () => {
  const record = ["docs", "adr", "0001-x.md"].join("/");
  const f = judgeScope({ paths: [], adrCitations: 5 }, [record], 5);
  assert.match(f[0], /decision record appeared/);
  assert.ok(f[0].includes(record));
});

test("judge refuses a listed path that no longer exists", () => {
  const f = judgeScope({ paths: ["a.md", "b.md"], adrCitations: 5 }, ["a.md"], 5);
  assert.match(f[0], /b\.md/);
});

test("judge refuses a count above the ceiling, naming both numbers", () => {
  const f = judgeScope({ paths: [], adrCitations: 5 }, [], 6);
  assert.match(f[0], /6/);
  assert.match(f[0], /ceiling 5/);
});

test("judge passes a tree that matches", () => {
  assert.deepEqual(judgeScope({ paths: ["a.md"], adrCitations: 5 }, ["a.md"], 4), []);
});
