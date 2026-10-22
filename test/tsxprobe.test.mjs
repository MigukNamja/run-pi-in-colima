// #191 — the tsx runtime probe (test/lib/tsx-runtime.mjs) and its consumers.
//
// The probe answers one question, once per process: can this environment
// load real TS modules through tsx? When it cannot (esbuild platform binary
// missing — a darwin-installed node_modules bound into a linux-arm64
// container; or a worktree with no node_modules at all), the three
// tsx-spawning suites must SKIP their affected tests with a named reason —
// a standing "N fail — environmental" baseline is where real regressions
// hide. Asserted here: the probe's caching (one child spawn per process,
// observable via the probe's own counter), the forced-fail override
// (TSX_RUNTIME_PROBE=unavailable — the documented way to verify the skip
// path without breaking node_modules), the named-reason string, and the
// consumer wiring: exactly the tsx-needing tests are tagged, nothing else —
// narrow skip, per #191's spec.
//
// Misses: a live node_modules without the platform binary (the forced
// override covers the branch; a fresh container reproduces it naturally);
// the skipped tests' own assertions (identical code, just gated).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  TSX_SKIP_REASON,
  probeSpawnCount,
  resetTsxProbeForTests,
  tsxRuntimeAvailable,
  tsxSkipOption,
} from "./lib/tsx-runtime.mjs";

const ROOT = resolve(import.meta.dirname, "..");

test("the probe answers once per process: a second call never re-spawns the child", () => {
  resetTsxProbeForTests();
  const first = tsxRuntimeAvailable();
  assert.equal(typeof first, "boolean");
  assert.equal(probeSpawnCount.value, 1, "the first call spawns the probe child");
  assert.equal(tsxRuntimeAvailable(), first, "the verdict is stable");
  assert.equal(probeSpawnCount.value, 1, "the cached verdict is served without a second spawn");
});

test("the forced-fail override (TSX_RUNTIME_PROBE=unavailable) drives the skip path without touching node_modules", () => {
  const saved = process.env.TSX_RUNTIME_PROBE;
  try {
    process.env.TSX_RUNTIME_PROBE = "unavailable";
    resetTsxProbeForTests();
    assert.equal(tsxRuntimeAvailable(), false);
    assert.equal(tsxSkipOption(), TSX_SKIP_REASON);
  } finally {
    if (saved === undefined) delete process.env.TSX_RUNTIME_PROBE;
    else process.env.TSX_RUNTIME_PROBE = saved;
    resetTsxProbeForTests();
  }
});

test("the skip reason is the named, human-readable phrase #191 specifies", () => {
  assert.match(TSX_SKIP_REASON, /tsx runtime unavailable \(esbuild platform binary missing\) in this environment/);
});

test("the skip option is consistent with the cached verdict — undefined when the runtime works", () => {
  resetTsxProbeForTests();
  const available = tsxRuntimeAvailable();
  assert.equal(tsxSkipOption(), available ? undefined : TSX_SKIP_REASON);
});

test("the probe actually exercises tsx on a real TS file, not just node", () => {
  // The verdict in a working environment must come from a real tsx
  // transform of an imported .ts file — the suites' `-e` wrappers are plain
  // JS that import real TS, so the probe must measure exactly that (inline
  // TS in the eval string would measure the wrong thing: tsx does not
  // transform the `-e` string itself).
  const src = readFileSync(resolve(ROOT, "test", "lib", "tsx-runtime.mjs"), "utf8");
  assert.match(src, /"--import", "tsx", "--input-type=module", "-e"/, "the probe runs the exact mechanism the suites use");
  assert.match(src, /probe\.ts/, "the probe imports a real .ts file through tsx's file hooks");
  assert.match(src, /: number/, "the probe file is real TS — plain node would fail it");
  assert.match(src, /tsx-ok-/, "the probe verifies the child's output, not merely its exit code");
});

// --- consumer wiring: narrow skip, exactly where children need tsx ------------

test("all three tsx-spawning suites consult the shared probe", () => {
  for (const f of ["commitgate", "herdrbroker", "skilltool"]) {
    const src = readFileSync(resolve(ROOT, "test", `${f}.test.mjs`), "utf8");
    assert.match(src, /from "\.\/lib\/tsx-runtime\.mjs"/, `${f}.test.mjs must import the shared probe`);
    assert.match(src, /tsxSkipOption\(\)/, `${f}.test.mjs must compute the skip option through the probe`);
  }
});

test("commitgate: all six classification tests are tagged — every one spawns a tsx child", () => {
  const src = readFileSync(resolve(ROOT, "test", "commitgate.test.mjs"), "utf8");
  const tests = src.match(/^test\(/gm)?.length ?? 0;
  assert.equal(tests, 6, "the file's whole surface is tsx-classification tests");
  assert.equal((src.match(/\{ skip: tsxSkip \}/g) ?? []).length, 6, "all six tagged");
});

test("skilltool: exactly the six execute-matrix tests are tagged — the grep-level tests run regardless", () => {
  const src = readFileSync(resolve(ROOT, "test", "skilltool.test.mjs"), "utf8");
  const tagged = src.match(/^test\("[^"]+", \{ skip: tsxSkip \}/gm) ?? [];
  assert.equal(tagged.length, 6, "six tagged");
  for (const line of tagged) assert.match(line, /execute matrix:/, "only the execute matrix spawns tsx");
  // and the grep-level tests are NOT tagged
  for (const name of [
    "the shim is never host-mirrored",
    "the installer provisions the shim when absent",
    "severity is WARN, not the fork's die",
    "the committed shim carries the repo-owned header",
  ]) {
    const t = src.split("\n").find((l) => l.startsWith(`test("${name}`));
    assert.ok(t, `missing test: ${name}`);
    assert.doesNotMatch(t, /skip: tsxSkip/, `"${name}" must run without tsx`);
  }
});

test("herdrbroker: exactly the two #115 tests are tagged — everything else is tsx-free", () => {
  const src = readFileSync(resolve(ROOT, "test", "herdrbroker.test.mjs"), "utf8");
  const tagged = src.match(/^test\("[^"]+", \{ skip: tsxSkip \}/gm) ?? [];
  assert.equal(tagged.length, 2, "two tagged");
  for (const line of tagged) assert.match(line, /#115:/, "only the driveFork tests import the real fork bytes via tsx");
  assert.match(src, /const tsxSkip = tsxSkipOption\(\);/, "the skip option is computed once per process");
});
