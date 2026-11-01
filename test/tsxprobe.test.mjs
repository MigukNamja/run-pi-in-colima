// #191 — the tsx runtime probe (test/lib/tsx-runtime.mjs) and its consumers.
//
// The probe answers one question, once per process: can this environment
// load real TS modules through tsx? When it cannot (esbuild platform binary
// missing — a darwin-installed node_modules bound into a linux-arm64
// container; or a worktree with no node_modules at all), the five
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

test("all five tsx-spawning suites consult the shared probe", () => {
  // Enumerated, and each entry's tagging is additionally pinned below.
  // copycode once adopted the probe without entering this list (#272 lesson):
  // keep the list and the per-suite guards in lockstep.
  for (const f of ["attachgate", "commitgate", "copycode", "herdrbroker", "skilltool"]) {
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

test("attachgate: tagged ⟺ the test drives the tsx spawn path — the byte-identity test runs regardless", () => {
  // Bidirectional (#272): the only tsx path in the file is run() (.bin/tsx),
  // so a test is tagged exactly when its body calls run(h, …). A count-only
  // pin is one-directional — it cannot catch an untagged spawner, which is
  // the exact bug #272 fixed.
  const src = readFileSync(resolve(ROOT, "test", "attachgate.test.mjs"), "utf8");
  const blocks = src.split(/\n(?=test\(")/).slice(1); // chunk 0 is header + helpers
  assert.ok(blocks.length >= 8, "parsed the test blocks");
  let taggedCount = 0;
  for (const b of blocks) {
    const name = b.match(/^test\("([^"]+)"/)[1];
    const tagged = /\{ skip: tsxSkip \}/.test(b.split("\n")[0]);
    const drives = /run\(h,/.test(b);
    assert.equal(tagged, drives, `tagging must match tsx use for "${name}"`);
    if (tagged) taggedCount += 1;
  }
  // The count is deliberate, not decoration: the per-test equality above
  // guards tagged⟺drives, while this pins the file's tsx-driving surface at
  // seven. If this fails because you added or removed an attachgate test,
  // update the pin intentionally — a silently drifting count is how the
  // copycode omission happened.
  assert.equal(taggedCount, 7, "the seven tsx-driving tests are tagged — added/removed one? update this pin deliberately");
  const byteIdentity = blocks.find((b) => b.startsWith('test("template and rendered tui.mts'));
  assert.ok(byteIdentity, "the byte-identity test exists");
  assert.doesNotMatch(byteIdentity.split("\n")[0], /skip: tsxSkip/, "the byte-identity test runs without tsx");
});

test("CI: the probe must report the runtime available — skips would mask a broken canonical env (#272)", { skip: process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true" ? undefined : "skip: CI-only — a local environment may legitimately skip" }, () => {
  // The cost of #191's skip-not-fail trade is that a permanently broken
  // canonical environment reads as green-with-skips forever. CI is where that
  // must never happen: the canonical image (ubuntu, npm ci from the committed
  // lockfile) is exactly the platform the lockfile must cover.
  resetTsxProbeForTests();
  assert.equal(
    tsxRuntimeAvailable(),
    true,
    "the canonical CI image must run tsx — if this fails, @esbuild/<linux-x64> is missing from the lockfile or the install",
  );
});
