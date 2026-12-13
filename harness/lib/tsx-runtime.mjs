
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const TSX_SKIP_REASON =
  "skip: tsx runtime unavailable (esbuild platform binary missing) in this environment";

export const tsxUnavailableReason = TSX_SKIP_REASON;

const PROBE_FILE = "const n: number = 1;\nconsole.log(`tsx-ok-${n}`);\n";

let cached = null;

export function probeTsxRuntime() {
  assert(cached === null || typeof cached === "boolean", `probeTsxRuntime cached ${JSON.stringify(cached)} from an earlier call, and every tsx suite reads this value to decide whether to skip — a cache holding anything but an answer or nothing skips suites on a host that has the runtime`);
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
  assert(!existsSync(dir), `probeTsxRuntime removed the ${JSON.stringify(dir)} it wrote probe.ts into, and a directory left behind carries the last run's probe file — a suite that probes again reuses it and reads the answer of a host that no longer has the runtime`);
  probeSpawnCount.value += 1;
  cached = r.status === 0 && (r.stdout || "").includes("tsx-ok-1");
  return cached;
}

export function tsxSkipOption() {
  assert(TSX_SKIP_REASON.startsWith("skip:"), `tsxSkipOption hands node --test ${JSON.stringify(TSX_SKIP_REASON)} when the tsx runtime is unavailable, and --test reads that string as a reason only while it carries the skip marker — a value that lost the prefix is reported as a failed test rather than a skip`);
  const available = probeTsxRuntime();
  assert(available !== undefined, `tsxSkipOption asked the probe whether tsx runs here and got ${JSON.stringify(available)} back, and undefined is falsy — every tsx suite would skip on a host that has the runtime and the run would report coverage it never measured`);
  return available ? undefined : TSX_SKIP_REASON;
}

export function resetTsxProbeForTests() {
  const had = cached;
  assert(had === null || typeof had === "boolean", `resetTsxProbeForTests threw away the probe answer ${JSON.stringify(had)}, which is either a boolean a probe reached or nothing yet — a third value means something other than probeTsxRuntime wrote the cache and the reset is hiding that`);
  assert(Number.isInteger(probeSpawnCount.value) && probeSpawnCount.value >= 0, `resetTsxProbeForTests cleared the cached answer but left the probe at ${JSON.stringify(probeSpawnCount.value)} spawns, and a test that counts probe spawns reads that counter — a reset that also cleared it would let a suite assert a probe it never saw run`);
  cached = null;
}

export const probeSpawnCount = { value: 0 };
