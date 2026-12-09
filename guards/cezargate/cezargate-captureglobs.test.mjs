import { test } from "node:test";
import assert from "node:assert/strict";
import { manifest } from "../../harness/lib/domainmapkit.mjs";
import { COVERAGE_CAPTURE_GLOBS } from "../../afk-run/src/afksync/afksync-suitecfg.mjs";

function suiteSkipGaps(map, globs) {
  const covered = new Set(globs);
  const gaps = [];
  for (const d of map.domains) {
    for (const s of d.suite) for (const g of s.rootGlobs ?? []) if (!covered.has(g)) gaps.push(`${d.name}: rootGlob ${g} is outside COVERAGE_CAPTURE_GLOBS`);
    if ((d.requires ?? []).length > 0) gaps.push(`${d.name}: declares requires that covcapture does not provision`);
  }
  return gaps;
}

test("covcapture's globs include every domain's rootGlobs and no domain declares requires, so a skipped suite step loses nothing", () => {
  assert.deepEqual(suiteSkipGaps(manifest(), COVERAGE_CAPTURE_GLOBS), []);
});

test("a fixture domain outside the capture globs, or with requires, fails the pin", () => {
  const fixture = { domains: [
    { name: "in", suite: [{ rootGlobs: [COVERAGE_CAPTURE_GLOBS[0]] }], requires: [] },
    { name: "out", suite: [{ rootGlobs: ["elsewhere/test/**/*.test.mjs"] }], requires: [] },
    { name: "needy", suite: [{}], requires: [{ path: "web/node_modules" }] },
  ] };
  assert.deepEqual(suiteSkipGaps(fixture, COVERAGE_CAPTURE_GLOBS), [
    "out: rootGlob elsewhere/test/**/*.test.mjs is outside COVERAGE_CAPTURE_GLOBS",
    "needy: declares requires that covcapture does not provision",
  ]);
});
