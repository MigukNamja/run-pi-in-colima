// tsx-runtime.mjs — the shared #191 probe: can THIS environment load real TS
// modules through tsx?
//
// Five suites spawn child processes that import real TS via tsx (tsx →
// esbuild → a platform binary):
//
//   test/attachgate.test.mjs  (7 tests)  .bin/tsx CLI driving the #236 probe block
//   test/commitgate.test.mjs  (6 tests)  spawnSync(node, ["--import", "tsx", …])
//   test/copycode.test.mjs    (1 test)   --import tsx against real extension bytes
//   test/herdrbroker.test.mjs (2 tests)  subprocess importing the real fork bytes
//   test/skilltool.test.mjs   (6 tests)  shim harness via tsx
//
// attachgate drives tsx through the .bin/tsx CLI rather than `node --import
// tsx`; the gate still targets the shared dependency — both mechanisms die in
// esbuild's generateBinPath when the platform binary is missing.
//
// When esbuild cannot run there, every one of those children exits 1 and the
// suites fail as assertion noise (1 !== 0) — verified 2026-10-22: this dev
// container is linux-arm64 but node_modules was installed on the darwin host
// and bind-mounted in, so only @esbuild/darwin-arm64 existed → TransformError
// in esbuild's generateBinPath. Worktrees fail sibling-wise (no node_modules
// at all). A standing "N fail — environmental" baseline is where real
// regressions hide, so the suites consult THIS probe and skip the affected
// individual tests with a named reason instead of failing.
//
// The probe is narrow and honest: it runs the EXACT mechanism the suites use
// (`node --import tsx --input-type=module -e` on a trivial inline TS snippet,
// cwd = the repo so tsx/typebox resolve) and caches the boolean once per
// process — suites stay byte-identical when the runtime works, plus one fast
// child spawn. Tests override it via TSX_RUNTIME_PROBE=unavailable to verify
// the skip path without breaking their own node_modules.
//
// Pinned by test/tsxprobe.test.mjs.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const TSX_SKIP_REASON =
  "skip: tsx runtime unavailable (esbuild platform binary missing) in this environment";

// The named reason is what node:test renders; keep the exported constant the
// full readable phrase and give callers the bare form too.
export const tsxUnavailableReason = TSX_SKIP_REASON;

// The probe mirrors the suites' EXACT mechanism, which is: a plain-JS `-e`
// wrapper that IMPORTS a real .ts file through tsx's file hooks (tsx does
// not transform the `-e` string itself — inline TS in the eval would measure
// the wrong thing). So: a throwaway probe.ts in the OS tmpdir, imported by a
// child whose cwd is the repo (tsx/typebox resolve from node_modules there).
const PROBE_FILE = "const n: number = 1;\nconsole.log(`tsx-ok-${n}`);\n";

let cached = null;

// true → the suites run everything as written; false → tsx-needing tests skip.
export function tsxRuntimeAvailable() {
  if (cached !== null) return cached;
  // Test override (#191 verification): force the unavailable branch without
  // mangling node_modules.
  if (process.env.TSX_RUNTIME_PROBE === "unavailable") {
    cached = false;
    return cached;
  }
  const dir = mkdtempSync(join(tmpdir(), "tsxprobe-"));
  const probeTs = join(dir, "probe.ts");
  writeFileSync(probeTs, PROBE_FILE);
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(probeTs).href)});`],
    { encoding: "utf8", cwd: resolve(import.meta.dirname, "..", "..") },
  );
  rmSync(dir, { recursive: true, force: true });
  probeSpawnCount.value += 1;
  cached = r.status === 0 && (r.stdout || "").includes("tsx-ok-1");
  return cached;
}

// The skip option value for test(): undefined (run normally) or the named
// reason. `test("name", { skip: tsxSkipOption() }, fn)` — node:test renders
// the string as the skip reason.
export function tsxSkipOption() {
  return tsxRuntimeAvailable() ? undefined : TSX_SKIP_REASON;
}

// Test seam: forget the cached verdict (a forced TSX_RUNTIME_PROBE set BEFORE
// the first call makes this unnecessary; this exists for probe-behavior tests
// that must observe the child spawn itself).
export function resetTsxProbeForTests() {
  cached = null;
}

// Test seam: observe that the probe ran (the spawn increments this counter).
export const probeSpawnCount = { value: 0 };
