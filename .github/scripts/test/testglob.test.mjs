import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { repoFiles } from "../../../harness/lib/repofiles.mjs";
import { globToRegExp, rootGlobs } from "../../../harness/lib/domainmapkit.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const FRONT_END = "vito/front-end/";

function npmTestGlobs() {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  return (pkg.scripts.test.match(/"([^"]+\.test\.mjs)"/g) ?? []).map((g) => g.slice(1, -1));
}

const discovered = (globs, files) => files.filter((f) => globs.some((g) => globToRegExp(g).test(f)));

test("every npm-test glob is recursive, so moving a suite into a subfolder never drops it", () => {
  const globs = npmTestGlobs();
  assert.ok(globs.length >= 1, "the test script carries explicit .test.mjs globs");
  for (const g of globs) assert.match(g, /^[^*]+\/\*\*\/\*\.test\.mjs$/, `${g} must be a <dir>/**/*.test.mjs sweep`);
});

test("a *.test.* file on disk that no domain glob discovers fails the gate, naming it", () => {
  const swept = [...new Set([...npmTestGlobs(), ...rootGlobs()])];
  const orphans = repoFiles(["*.test.*"], ROOT).filter(
    (f) => !f.startsWith(FRONT_END) && discovered(swept, [f]).length === 0,
  );
  assert.deepEqual(orphans, [], `${orphans.join(", ")} is matched by no domain test glob — place it under a swept test directory or its suite never runs`);
});

test("the root suite and npm test discover the same files", () => {
  const files = repoFiles(["*.test.mjs"], ROOT);
  assert.deepEqual(discovered(npmTestGlobs(), files), discovered(rootGlobs(), files).filter((f) => discovered(npmTestGlobs(), [f]).length));
});

test("moving a test file into a subfolder leaves the per-glob count unchanged; one outside every glob is not found", () => {
  const glob = "pkg/test/**/*.test.mjs";
  const before = ["pkg/test/a.test.mjs", "pkg/test/b.test.mjs"];
  const moved = ["pkg/test/a.test.mjs", "pkg/test/sub/b.test.mjs"];
  assert.equal(discovered([glob], moved).length, discovered([glob], before).length);
  assert.equal(discovered([glob], ["pkg/elsewhere/c.test.mjs"]).length, 0);
});

test("recorded per-directory counts of discovered test files (flat and nested together)", () => {
  const counts = {
    test: 16, payload: 14, guards: 25, ".github/scripts/test": 43, "bin/test": 23, "scanners/test": 12,
    "bin/lib/slice/tpl/test": 9, "bin/lib/image/test": 14, "bin/lib/test": 89, "credential-proxy/test": 20, "afk-run/test": 114, "herdr/test": 35,
    "tui-run/test": 6, "vmguard/test": 2, "comment-gate/test": 15, "vito/orchestrator/test": 28, "vito/back-end/test": 33,
  };
  const files = repoFiles(["*.test.mjs"], ROOT);
  for (const [dir, n] of Object.entries(counts)) {
    const got = files.filter((f) => f.startsWith(`${dir}/`) && globToRegExp(`${dir}/**/*.test.mjs`).test(f)).length;
    assert.ok(got >= n, `${dir}: ${got} discovered, recorded ${n}`);
  }
});
