
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const TSX_SKIP_REASON =
  "skip: tsx runtime unavailable (esbuild platform binary missing) in this environment";

export const tsxUnavailableReason = TSX_SKIP_REASON;

const PROBE_FILE = "const n: number = 1;\nconsole.log(`tsx-ok-${n}`);\n";

let cached = null;

export function tsxRuntimeAvailable() {
  if (cached !== null) return cached;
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

export function tsxSkipOption() {
  return tsxRuntimeAvailable() ? undefined : TSX_SKIP_REASON;
}

export function resetTsxProbeForTests() {
  cached = null;
}

export const probeSpawnCount = { value: 0 };
