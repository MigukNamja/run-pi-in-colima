import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = join(import.meta.dirname, "..", "..");
const repoTmp = join(repoRoot, "tmp");
const minFreeKbDefault = 1048576;
const maxRepoWalk = 256;

export function canExec(dir) {
  assert(typeof dir === "string" && dir.length > 0, `canExec was handed ${JSON.stringify(dir)}; it probes whether programs can run from a directory path`);
  let probe;
  let ok = false;
  try {
    mkdirSync(dir, { recursive: true });
    probe = mkdtempSync(join(dir, "exec-probe-"));
    const file = join(probe, "p.sh");
    writeFileSync(file, "#!/bin/sh\nexit 0\n");
    chmodSync(file, 0o755);
    ok = spawnSync(file).status === 0;
  } catch {
    ok = false;
  } finally {
    if (probe) rmSync(probe, { recursive: true, force: true });
  }
  assert(ok === false || existsSync(dir), `canExec answered ${JSON.stringify(ok)} about ${dir}; a true answer means the probed script ran, which needs the directory to exist`);
  return ok;
}

export function freeKb(dir) {
  assert(typeof dir === "string" && dir.length > 0, `freeKb was handed ${JSON.stringify(dir)}; it measures the free space of a directory path`);
  let kb = 0;
  try {
    const s = statfsSync(dir);
    kb = Math.floor((s.bavail * s.bsize) / 1024);
  } catch {
    kb = 0;
  }
  assert(Number.isInteger(kb) && kb >= 0, `freeKb measured ${dir} at ${kb}KB; free space is a non-negative whole number of kilobytes, or 0 when the directory cannot be measured`);
  return kb;
}

export function minFreeKb() {
  const raw = Number(process.env.VERIFY_TMP_MIN_KB);
  const kb = raw || minFreeKbDefault;
  assert(Number.isFinite(kb) && kb > 0, `VERIFY_TMP_MIN_KB=${JSON.stringify(process.env.VERIFY_TMP_MIN_KB)} left the floor at ${kb}KB; the floor is a positive number of kilobytes`);
  assert(kb === raw || kb === minFreeKbDefault, `the floor resolved to ${kb}KB, which is neither what VERIFY_TMP_MIN_KB set (${raw}) nor the ${minFreeKbDefault}KB default`);
  return kb;
}

export function inRepo(dir, exists = existsSync, depth = maxRepoWalk) {
  assert(typeof dir === "string" && dir.length > 0, `inRepo was asked about ${JSON.stringify(dir)}; it walks a directory path and its ancestors`);
  let at;
  try {
    at = realpathSync(dir);
  } catch {
    at = resolve(dir);
  }
  let found = false;
  for (let step = 0; step < depth && !found; step++) {
    found = exists(join(at, ".git"));
    const up = dirname(at);
    if (up === at) break;
    at = up;
  }
  assert(typeof found === "boolean", `inRepo answered ${JSON.stringify(found)} about ${dir}; it answers whether a .git entry sits on the path or any ancestor`);
  return found;
}

export function candidateList({ env = process.env, home = env.HOME, osTmp = tmpdir(), name = "suite" } = {}) {
  assert(typeof env === "object" && env !== null, `candidateList was handed ${JSON.stringify(env)} as env; it reads its candidates from environment variables`);
  const xdg = env.XDG_CACHE_HOME;
  const list = [env.TMPDIR, osTmp, env.CEZAR_GATE_SCRATCH, xdg && join(xdg, "cezar-gate", name), home && join(home, ".cache", "cezar-gate", name), "/state/tmp", home && join(home, "tmp", "cezar-gate", name)];
  const uniq = [...new Set(list.filter(Boolean))];
  assert(uniq.every((dir) => typeof dir === "string" && dir.length > 0), `candidateList kept ${JSON.stringify(uniq)}; every candidate is a non-empty directory path`);
  assert(new Set(uniq).size === uniq.length, `candidateList kept ${uniq.length} candidates but only ${new Set(uniq).size} are distinct; a duplicate would make the caller probe the same directory twice`);
  return uniq;
}

const reasonFor = (dir, { probe, exists, inside }) => {
  assert(typeof dir === "string" && dir.length > 0, `reasonFor was asked about ${JSON.stringify(dir)}; it names why one candidate directory cannot take the suite tmp`);
  if (inside(dir)) return "in-repo";
  if (probe(dir)) return null;
  const reason = exists(dir) ? "noexec" : "missing";
  assert(reason === "noexec" || reason === "missing", `reasonFor answered ${JSON.stringify(reason)} about ${dir}; an unusable candidate is named noexec or missing`);
  return reason;
};

const scanCandidates = ({ candidates, probes, free, minKb, log, roomy }) => {
  assert(Array.isArray(candidates), `scanCandidates was handed ${JSON.stringify(candidates)}; it walks a list of candidate directories in order`);
  for (const dir of candidates) {
    const reason = reasonFor(dir, probes);
    const kb = reason ? 0 : free(dir);
    if (reason) log.push(`skip ${dir}: ${reason}`);
    else if (kb < minKb) {
      log.push(`skip ${dir}: low-space (${kb}KB < ${minKb}KB)`);
      roomy.push({ dir, kb });
    } else {
      log.push(`chosen ${dir}`);
      return dir;
    }
  }
  assert(log.length === candidates.length, `scanCandidates walked ${candidates.length} candidates but logged ${log.length} lines; every candidate is accounted for as chosen, skipped or low-space`);
  return null;
};

const pickRoomy = ({ roomy, minKb, log }) => {
  assert(Array.isArray(roomy) && roomy.length > 0, `pickRoomy was handed ${JSON.stringify(roomy)}; it chooses among the candidates that had some free space`);
  const best = roomy.reduce((m, c) => (c.kb > m.kb ? c : m));
  assert(best.kb < minKb, `pickRoomy weighed ${JSON.stringify(best)} against the ${minKb}KB floor; a roomy candidate has some free space but less than the floor`);
  const warn = `no candidate has ${minKb}KB free; using ${best.dir} with ${best.kb}KB`;
  log.push(`chosen ${best.dir}: ${warn}`);
  return { dir: best.dir, ceiling: null, warn, log };
};

export function chooseScratch({ candidates = candidateList(), probe = canExec, free = freeKb, minKb = minFreeKb(), exists = existsSync, inside = inRepo, repoTmp: last = repoTmp, repoRoot: root = repoRoot } = {}) {
  assert(Array.isArray(candidates), `chooseScratch was handed ${JSON.stringify(candidates)} as candidates; it chooses among a list of directories`);
  const log = [];
  const roomy = [];
  const probes = { probe, exists, inside };
  const usable = scanCandidates({ candidates, probes, free, minKb, log, roomy });
  let choice;
  if (usable) choice = { dir: usable, ceiling: null, warn: null, log };
  else if (roomy.length) choice = pickRoomy({ roomy, minKb, log });
  else if (probe(last)) {
    const warn = `only in-repo scratch can run programs; GIT_CEILING_DIRECTORIES must be ${root}`;
    log.push(`chosen ${last}: ${warn}`);
    choice = { dir: last, ceiling: root, warn, log };
  } else {
    log.push(`skip ${last}: ${reasonFor(last, { probe, exists, inside: () => false })}`);
    choice = { dir: null, ceiling: null, warn: null, log };
  }
  assert(choice.log.every((line) => typeof line === "string" && line.length > 0), `chooseScratch logged ${JSON.stringify(choice.log)}; every line names the candidate it skipped or chose and why`);
  assert(choice.dir === null || (typeof choice.dir === "string" && choice.dir.length > 0), `chooseScratch chose ${JSON.stringify(choice.dir)}; it names a directory or refuses every candidate`);
  return choice;
}

export function execBase(opts = {}) {
  assert(typeof opts === "object" && opts !== null, `execBase was handed ${JSON.stringify(opts)}; it takes chooseScratch overrides as one object`);
  const base = chooseScratch({ minKb: 0, ...opts }).dir ?? tmpdir();
  assert(typeof base === "string" && base.length > 0, `execBase resolved to ${JSON.stringify(base)}; it names a directory programs can run from`);
  return base;
}

export function makeSuiteTmp(base = execBase()) {
  assert(typeof base === "string" && base.length > 0, `makeSuiteTmp was handed ${JSON.stringify(base)}; it makes a fresh directory inside a base directory`);
  const dir = mkdtempSync(join(base, "suite-tmp-"));
  assert(typeof dir === "string" && dir.startsWith(base), `makeSuiteTmp created ${JSON.stringify(dir)}; the fresh directory sits inside the base it was given`);
  return dir;
}

export function reapSuiteTmp(dir, remove = rmSync) {
  assert(typeof dir === "string" && dir.length > 0, `reapSuiteTmp was handed ${JSON.stringify(dir)}; it removes a suite tmp directory`);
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
  assert(left.every((entry) => typeof entry === "string" && entry.length > 0), `reapSuiteTmp left ${JSON.stringify(left)} in ${dir}; every entry names one leftover, as a string`);
  return left;
}

export function leakLine(left) {
  assert(Array.isArray(left), `leakLine was handed ${JSON.stringify(left)}; it turns the entries a suite left behind into one line`);
  if (left.length === 0) return "";
  const shown = left.slice(0, 10).join(", ");
  const more = left.length > 10 ? `, +${left.length - 10} more` : "";
  const line = `test-parallel: ${left.length} temp entries left behind by tests (removed): ${shown}${more}`;
  assert(line.includes(String(left[0])), `leakLine rendered ${JSON.stringify(line)}; the line names the first entry the suite left behind`);
  return line;
}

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
