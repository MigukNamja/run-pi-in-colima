/**
 * Seam: the names docs/architecture/gates.md uses — the hooks, the npm gate
 * scripts and the repo paths it cites — each resolved against the tree, and
 * every gate row's owning suite matched by an npm test glob. A doc that names a
 * deleted path, an undefined script or a suite no glob runs fails here; so does
 * a decision record creeping back in.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { doc } from "../harness/lib/domainmapkit.mjs";
import { HOOKS, ROOT, assertOwningSuitesSwept, assertPathsTracked, backticked, docPathTokens, gateRowSuitePaths, hookFileTexts, pkgJson } from "./gatesmapkit.mjs";
import { trackedCountsUnder } from "../harness/lib/repofiles.mjs";

test("every hook and npm gate script is named, and every name resolves", () => {
  const text = doc();
  for (const hook of readdirSync(HOOKS)) {
    assert.ok(text.includes(`.githooks/${hook}`), `.githooks/${hook} is not named in docs/architecture/gates.md`);
  }
  const hookTokens = [...new Set(backticked(text, "\\.githooks/[A-Za-z0-9._-]+"))];
  assert.ok(hookTokens.length > 0, "docs/architecture/gates.md names no .githooks/ file, so the hook check below compared nothing against nothing");
  const tracked = trackedCountsUnder(hookTokens, ROOT);
  for (const token of hookTokens) {
    assert.equal(tracked.get(token), 1, `docs/architecture/gates.md names ${token}, which is not tracked`);
  }
  const scripts = pkgJson().scripts;
  const gateScripts = Object.entries(scripts)
    .filter(([, cmd]) => /verify-local\.sh|graphscan\.py|complexity\.test\.mjs|repowise/.test(cmd))
    .map(([name]) => name);
  assert.ok(gateScripts.length >= 4, `expected the gate scripts in package.json, found: ${gateScripts.join(", ")}`);
  for (const name of gateScripts) {
    assert.ok(text.includes(`npm run ${name}`), `package.json's "${name}" script runs a gate but docs/architecture/gates.md never names it — a reader cannot reach the command`);
  }
  for (const token of new Set(backticked(text, "npm run [A-Za-z0-9:_-]+"))) {
    assert.ok(token.slice("npm run ".length) in scripts, `docs/architecture/gates.md names "${token}", which package.json does not define`);
  }
});

test("every repo path the doc names is tracked, and every gate row names a swept owning suite", () => {
  const rowPaths = gateRowSuitePaths();
  const tracked = assertPathsTracked(docPathTokens(doc()), rowPaths.flat());
  const globs = [...pkgJson().scripts.test.matchAll(/"([^"]+\.test\.mjs)"/g)].map((m) => m[1]);
  assert.ok(globs.length > 1, `package.json's test script carries ${globs.length} suite glob(s), and one glob cannot show a suite is swept by the npm test surface`);
  const sweeps = (file) =>
    globs.some((g) => {
      const m = g.match(/^(.*?)\/\*\*\/\*\.test\.mjs$/);
      return m ? new RegExp(`^${m[1]}/(?:[^/]+/)*[^/]+\\.test\\.mjs$`).test(file) : false;
    });
  assertOwningSuitesSwept(rowPaths, tracked, sweeps);
});

test("the gates doc cites no decision-record path", () => {
  assert.ok(!doc().includes(["docs", "adr"].join("/")), "docs/architecture/gates.md cites a decision record, and the repo keeps no decision records");
  assert.ok(hookFileTexts().length > 0, "the hook texts the row derivations read came back empty");
});