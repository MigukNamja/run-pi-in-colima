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
} from "../../harness/lib/tsx-runtime.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");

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
  const src = readFileSync(resolve(ROOT, "harness", "lib", "tsx-runtime.mjs"), "utf8");
  assert.match(src, /"--import", "tsx", "--input-type=module", "-e"/, "the probe runs the exact mechanism the suites use");
  assert.match(src, /probe\.ts/, "the probe imports a real .ts file through tsx's file hooks");
  assert.match(src, /: number/, "the probe file is real TS — plain node would fail it");
  assert.match(src, /tsx-ok-/, "the probe verifies the child's output, not merely its exit code");
});


test("all six tsx-spawning suites consult the shared probe", () => {
  for (const [f, ...dir] of [["attachgate", "tui-run", "test"], ["commitgate", "comment-gate", "test"], ["commitgate-failures", "comment-gate", "test"], ["copycode", "payload"], ["herdrbroker-fork", "herdr", "test", "herdrbroker"], ["skilltool", "payload"]]) {
    const src = readFileSync(resolve(ROOT, ...dir, `${f}.test.mjs`), "utf8");
    assert.match(src, /tsx-runtime\.mjs/, `${f}.test.mjs must import the shared probe`);
    assert.match(src, /tsxSkipOption\(\)/, `${f}.test.mjs must compute the skip option through the probe`);
  }
});

test("commitgate: all thirteen classification tests are tagged — every one spawns a tsx child", () => {
  const src = readFileSync(resolve(ROOT, "comment-gate", "test", "commitgate.test.mjs"), "utf8");
  const fail = readFileSync(resolve(ROOT, "comment-gate", "test", "commitgate-failures.test.mjs"), "utf8");
  const tests = (src.match(/^test\(/gm)?.length ?? 0) + (fail.match(/^test\(/gm)?.length ?? 0);
  assert.equal(tests, 13, "the split's whole surface is tsx-classification tests (6 bypass + 7 failure)");
  assert.equal(src.match(/^test\(/gm)?.length, 6, "the bypass file holds the six classification tests");
  assert.equal(fail.match(/^test\(/gm)?.length, 7, "the failures file holds the seven #299 tests");
  assert.equal((src.match(/\{ skip: tsxSkip \}/g) ?? []).length, 6, "all six bypass tests tagged");
  assert.equal((fail.match(/\{ skip: tsxSkip \}/g) ?? []).length, 7, "all seven failure tests tagged");
});

test("skilltool: exactly the six execute-matrix tests are tagged — the grep-level tests run regardless", () => {
  const src = readFileSync(resolve(ROOT, "payload", "skilltool.test.mjs"), "utf8");
  const tagged = src.match(/^test\("[^"]+", \{ skip: tsxSkip \}/gm) ?? [];
  assert.equal(tagged.length, 6, "six tagged");
  for (const line of tagged) assert.match(line, /execute matrix:/, "only the execute matrix spawns tsx");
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
  const src = readFileSync(resolve(ROOT, "herdr", "test", "herdrbroker", "herdrbroker-fork.test.mjs"), "utf8");
  const tagged = src.match(/^test\("[^"]+", \{ skip: tsxSkip \}/gm) ?? [];
  assert.equal(tagged.length, 2, "two tagged");
  for (const line of tagged) assert.match(line, /#115:/, "only the driveFork tests import the real fork bytes via tsx");
  assert.match(src, /const tsxSkip = tsxSkipOption\(\);/, "the skip option is computed once per process");
  const entry = readFileSync(resolve(ROOT, "herdr", "test", "herdrbroker", "herdrbroker.test.mjs"), "utf8");
  assert.doesNotMatch(entry, /tsxSkip/, "the entry suite is tsx-free — only the fork suite drives the tsx spawn path (#662's cleave)");
});

test("attachgate: tagged ⟺ the test drives the tsx spawn path — the byte-identity test runs regardless", () => {
  const src = readFileSync(resolve(ROOT, "tui-run", "test", "attachgate.test.mjs"), "utf8");
  const blocks = src.split(/\n(?=test\(")/).slice(1);
  assert.ok(blocks.length >= 8, "parsed the test blocks");
  let taggedCount = 0;
  for (const b of blocks) {
    const name = b.match(/^test\("([^"]+)"/)[1];
    const tagged = /\{ skip: tsxSkip \}/.test(b.split("\n")[0]);
    const drives = /run\(h,/.test(b);
    assert.equal(tagged, drives, `tagging must match tsx use for "${name}"`);
    if (tagged) taggedCount += 1;
  }
  assert.equal(taggedCount, 7, "the seven tsx-driving tests are tagged — added/removed one? update this pin deliberately");
  const byteIdentity = blocks.find((b) => b.startsWith('test("template and rendered tui.mts'));
  assert.ok(byteIdentity, "the byte-identity test exists");
  assert.doesNotMatch(byteIdentity.split("\n")[0], /skip: tsxSkip/, "the byte-identity test runs without tsx");
});

test("CI: the probe must report the runtime available — skips would mask a broken canonical env (#272)", { skip: process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true" ? undefined : "skip: CI-only — a local environment may legitimately skip" }, () => {
  resetTsxProbeForTests();
  assert.equal(
    tsxRuntimeAvailable(),
    true,
    "the canonical CI image must run tsx — if this fails, @esbuild/<linux-x64> is missing from the lockfile or the install",
  );
});
