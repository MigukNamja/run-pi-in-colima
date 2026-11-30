import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const repoTmp = join(import.meta.dirname, "..", "..", "tmp");

export const canExec = (dir) => {
  let probe;
  try {
    mkdirSync(dir, { recursive: true });
    probe = mkdtempSync(join(dir, "exec-probe-"));
    const file = join(probe, "p.sh");
    writeFileSync(file, "#!/bin/sh\nexit 0\n");
    chmodSync(file, 0o755);
    return spawnSync(file).status === 0;
  } catch {
    return false;
  } finally {
    if (probe) rmSync(probe, { recursive: true, force: true });
  }
};

export const execBase = ({ candidates = [tmpdir(), process.env.CEZAR_GATE_SCRATCH, repoTmp, "/state/tmp"], probe = canExec } = {}) =>
  candidates.filter(Boolean).find((dir) => probe(dir)) ?? tmpdir();

export const freeKb = (dir) => {
  try {
    const s = statfsSync(dir);
    return Math.floor((s.bavail * s.bsize) / 1024);
  } catch {
    return 0;
  }
};

export const minFreeKb = () => Number(process.env.VERIFY_TMP_MIN_KB) || 1048576;

export const resolveExecBase = ({ candidates = [tmpdir(), process.env.CEZAR_GATE_SCRATCH, repoTmp, "/state/tmp"], probe = canExec, free = freeKb, minKb = minFreeKb() } = {}) =>
  candidates.filter(Boolean).find((dir) => probe(dir) && free(dir) >= minKb) ?? null;

export const makeSuiteTmp = (base = execBase()) => mkdtempSync(join(base, "suite-tmp-"));

export const reapSuiteTmp = (dir, remove = rmSync) => {
  let left = [];
  try {
    left = readdirSync(dir);
  } catch {
    return left;
  }
  try {
    remove(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (err) {
    left = [...left, `(reap failed: ${err.code ?? err.message})`];
  }
  return left;
};

export const leakLine = (left) => {
  if (left.length === 0) return "";
  const shown = left.slice(0, 10).join(", ");
  const more = left.length > 10 ? `, +${left.length - 10} more` : "";
  return `test-parallel: ${left.length} temp entries left behind by tests (removed): ${shown}${more}`;
};

if (process.argv[1] === import.meta.filename && process.argv[2] === "--resolve") {
  const dir = resolveExecBase();
  if (!dir) {
    process.stderr.write(`suite-tmpdir: no temp directory can execute files with ${minFreeKb()}KB free (tried TMPDIR/os.tmpdir(), CEZAR_GATE_SCRATCH, repo tmp/, /state/tmp)\n`);
    process.exit(75);
  }
  process.stdout.write(`${dir}\n`);
}
