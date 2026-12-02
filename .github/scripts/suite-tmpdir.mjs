import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = join(import.meta.dirname, "..", "..");
const repoTmp = join(repoRoot, "tmp");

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

export const freeKb = (dir) => {
  try {
    const s = statfsSync(dir);
    return Math.floor((s.bavail * s.bsize) / 1024);
  } catch {
    return 0;
  }
};

export const minFreeKb = () => Number(process.env.VERIFY_TMP_MIN_KB) || 1048576;

export const inRepo = (dir, exists = existsSync) => {
  let at;
  try {
    at = realpathSync(dir);
  } catch {
    at = resolve(dir);
  }
  for (;;) {
    if (exists(join(at, ".git"))) return true;
    const up = dirname(at);
    if (up === at) return false;
    at = up;
  }
};

export const candidateList = ({ env = process.env, home = env.HOME, osTmp = tmpdir(), name = "suite" } = {}) => {
  const xdg = env.XDG_CACHE_HOME;
  const list = [env.TMPDIR, osTmp, env.CEZAR_GATE_SCRATCH, xdg && join(xdg, "cezar-gate", name), home && join(home, ".cache", "cezar-gate", name), "/state/tmp", home && join(home, "tmp", "cezar-gate", name)];
  return [...new Set(list.filter(Boolean))];
};

const reasonFor = (dir, { probe, exists, inside }) => {
  if (inside(dir)) return "in-repo";
  if (probe(dir)) return null;
  return exists(dir) ? "noexec" : "missing";
};

export const chooseScratch = ({ candidates = candidateList(), probe = canExec, free = freeKb, minKb = minFreeKb(), exists = existsSync, inside = inRepo, repoTmp: last = repoTmp, repoRoot: root = repoRoot } = {}) => {
  const log = [];
  const roomy = [];
  const probes = { probe, exists, inside };
  for (const dir of candidates) {
    const reason = reasonFor(dir, probes);
    const kb = reason ? 0 : free(dir);
    if (reason) log.push(`skip ${dir}: ${reason}`);
    else if (kb < minKb) {
      log.push(`skip ${dir}: low-space (${kb}KB < ${minKb}KB)`);
      roomy.push({ dir, kb });
    } else {
      log.push(`chosen ${dir}`);
      return { dir, ceiling: null, warn: null, log };
    }
  }
  if (roomy.length) {
    const best = roomy.reduce((m, c) => (c.kb > m.kb ? c : m));
    const warn = `no candidate has ${minKb}KB free; using ${best.dir} with ${best.kb}KB`;
    log.push(`chosen ${best.dir}: ${warn}`);
    return { dir: best.dir, ceiling: null, warn, log };
  }
  if (!probe(last)) {
    log.push(`skip ${last}: ${reasonFor(last, { probe, exists, inside: () => false })}`);
    return { dir: null, ceiling: null, warn: null, log };
  }
  const warn = `only in-repo scratch can run programs; GIT_CEILING_DIRECTORIES must be ${root}`;
  log.push(`chosen ${last}: ${warn}`);
  return { dir: last, ceiling: root, warn, log };
};

export const execBase = (opts = {}) => chooseScratch({ minKb: 0, ...opts }).dir ?? tmpdir();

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
  const pick = chooseScratch();
  for (const line of pick.log) process.stderr.write(`suite-tmpdir: ${line}\n`);
  if (!pick.dir) {
    process.stderr.write("suite-tmpdir: no directory anywhere can execute files\n");
    process.exit(75);
  }
  process.stdout.write(`${pick.dir}\n`);
  if (pick.ceiling) process.stdout.write(`GIT_CEILING_DIRECTORIES=${pick.ceiling}\n`);
}
