import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const ANCHORS = ["ROOT", "REPO_ROOT"];
const CALL = new RegExp(`\\b(?:join|resolve)\\(\\s*(?:${ANCHORS.join("|")})\\s*((?:,\\s*(?:"[^"\\n]*"|'[^'\\n]*'|\`[^\`$\\n]*\`)\\s*)+)\\)`, "g");
const LITERAL = /"([^"\n]*)"|'([^'\n]*)'|`([^`$\n]*)`/g;
const A = ANCHORS[0];
const INSTALLED_DEPS = /^node_modules(\/|$)/;
const ALLOWANCES = new Map([
  ["tmp", "vito/orchestrator/test/handback-docker.test.mjs mkdirs it recursively before use; it must sit under the home mount so Colima can bind it"],
  [".sandcastle/known-container-red.json", "provisioned by the fixture that needs it"],
  [".sandcastle/Dockerfile.afk", "guards/repowisepin.test.mjs reads it only under existsSync, so a clean clone skips that branch"],
]);

function git(args, opts = {}) {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28, ...opts });
  return r;
}

export function anchoredPaths(src) {
  const found = new Set();
  for (const m of src.matchAll(CALL)) {
    const parts = [...m[1].matchAll(LITERAL)].map((l) => l[1] ?? l[2] ?? l[3]);
    found.add(parts.join("/").replace(/\/+/g, "/"));
  }
  return found;
}

export function ignoredByTrackedRules(paths) {
  const tracked = git(["ls-files", "-z", "--", "*.gitignore"], { cwd: ROOT }).stdout.split("\0").filter(Boolean);
  const dir = mkdtempSync(join(tmpdir(), "ignoredreads-"));
  try {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    assert.equal(git(["init", "-q"], { cwd: dir, env }).status, 0);
    writeFileSync(join(dir, ".git", "info", "exclude"), "");
    for (const f of tracked) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), readFileSync(join(ROOT, f)));
    }
    const r = git(["check-ignore", "--no-index", "-z", "--stdin"], { cwd: dir, env, input: [...paths].join("\0") + "\0" });
    assert.ok(r.status === 0 || r.status === 1, `git check-ignore failed: ${r.stderr}`);
    return new Set(r.stdout.split("\0").filter(Boolean));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("no test builds a repo-root path to a file the tracked .gitignore files exclude", () => {
  const tests = git(["ls-files", "-z", "--", "*.test.mjs"], { cwd: ROOT }).stdout.split("\0").filter(Boolean);
  const byPath = new Map();
  for (const t of tests) {
    for (const p of anchoredPaths(readFileSync(join(ROOT, t), "utf8"))) {
      if (!byPath.has(p)) byPath.set(p, []);
      byPath.get(p).push(t);
    }
  }
  const ignored = ignoredByTrackedRules(byPath.keys());
  const offenders = [];
  for (const p of [...ignored].filter((x) => !ALLOWANCES.has(x) && !INSTALLED_DEPS.test(x)).sort()) {
    for (const t of byPath.get(p)) offenders.push(`${t} reads ignored ${p}`);
  }
  assert.deepEqual(offenders, [], "a test builds a repo-root path to a gitignored file the clean clone lacks; self-provision the fixture or allowlist it here with proof");
});

test("anchoredPaths extracts only repo-root-anchored literal paths", () => {
  const src = `join(${A}, "d", "f.mts"); join(dir, "d", "x"); resolve(${A}, \`a/b\`); join(${A}, name)`;
  assert.deepEqual([...anchoredPaths(src)].sort(), ["a/b", "d/f.mts"]);
});

test("a planted repo-root read of a tracked-rule-ignored file is flagged, and the verdict ignores host excludes", () => {
  const planted = anchoredPaths(`readFileSync(join(${A}, ".sandcastle", ".env"))`);
  assert.deepEqual([...ignoredByTrackedRules(planted)], [".sandcastle/.env"]);
  assert.deepEqual([...ignoredByTrackedRules(new Set(["guards/ignoredreads.test.mjs"]))], []);
});
