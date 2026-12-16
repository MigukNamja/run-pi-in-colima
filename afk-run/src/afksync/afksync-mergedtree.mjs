import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { RECONCILE_MIN_GIT, hostToolGap, hostToolGapRefusal, afksyncGit, mergeTreeRun } from "./afksync-base.mjs";
import { runGateCommand } from "./afksync-bounded.mjs";
import { failingStepSections, tailOf } from "./afksync-gatelog.mjs";
import { failingTestsFrom, nonFfRepair } from "./afksync-refusal.mjs";
import { versionAtLeast } from "./afksync-suitecfg.mjs";
import { copyTree } from "./afksync-copytree.mjs";

export function checkCapability({ root, gate }) {
  assert(gate === null || gate === undefined || typeof gate === "object", `the capability check reads the pinned gitVersion (${JSON.stringify(gate?.gitVersion)}) off the gate before it asks the host what it runs`);
  const version = (gate.gitVersion ?? afksyncGit(["--version"], root).stdout ?? "").trim();
  assert(typeof version === "string", `the host's git answers ${JSON.stringify(version)}, which is what decides whether the gated reconcile can pre-check a merge at all`);
  if (versionAtLeast(version)) return null;
  return {
    kind: "capability",
    repair:
      `the gated reconcile merge needs git ${RECONCILE_MIN_GIT}+ (merge-tree --write-tree); this host runs ${version || "an unparseable git"} — ` +
      `the runner will not attempt a merge it cannot pre-check. Upgrade git, or merge by hand.`,
    mergeErr: null,
    detail: `git too old for the reconcile fallback: ${version || "unknown"}`,
  };
}

export function probeMergedTree({ root, branch, hostBranch }) {
  assert(typeof branch === "string" && branch !== "", `the pre-check merges ${JSON.stringify(branch)} into HEAD's tree without naming either branch for a write`);
  const mt = mergeTreeRun({ root, base: "HEAD", branch });
  const stderr = mt.stderr.trim();
  if (mt.status === 1) {
    return {
      tree: null,
      refusal: {
        kind: "non-ff",
        repair: nonFfRepair(hostBranch, branch),
        mergeErr: stderr || "merge-tree reported a conflict between the two sides.",
        detail: stderr || "merge-tree conflict",
      },
    };
  }
  if (mt.status !== 0) {
    return {
      tree: null,
      refusal: {
        kind: "plumbing",
        repair:
          "the read-only merge pre-check (git merge-tree) failed — git's real output below is the diagnosis; " +
          "the runner will not attempt a real merge without a clean pre-check (fail closed).",
        mergeErr: mt.stderr,
        detail: stderr,
      },
    };
  }
  assert(typeof mt.tree === "string" && mt.tree.length >= 7, `the pre-check merged ${branch} cleanly and git wrote the tree ${JSON.stringify(mt.tree)}, and the reconcile fallback merges that tree — a clean pre-check that wrote no tree would hand the fallback nothing to merge and report a reconcile the host branch never got`);
  return { tree: mt.tree, refusal: null };
}

function copyGateLog({ root, logPath }) {
  assert(typeof logPath === "string" && logPath !== "", `the gate's captured output is copied out of ${JSON.stringify(logPath)}, which the throwaway worktree takes with it`);
  let kept = null;
  try {
    const dir = join(root, ".sandcastle", "logs");
    const path = join(dir, `gate-${logPath.split("/").pop()}`);
    mkdirSync(dir, { recursive: true });
    const text = readFileSync(logPath, "utf8");
    writeFileSync(path, text);
    kept = { kept: path.split("/").pop(), text };
  } catch {
    kept = null;
  }
  assert(kept === null || typeof kept.text === "string", `copying ${JSON.stringify(logPath)} answered ${JSON.stringify(kept?.kept)}; a copy that carries no text is no copy`);
  return kept;
}

function annotateFailures(refusal, text) {
  assert(refusal && typeof refusal === "object", `the refusal filed as ${JSON.stringify(refusal?.detail)} gains the failing steps' own output, not only the captured tail`);
  assert(typeof text === "string", `the failing steps are picked out of ${JSON.stringify(String(text).slice(0, 40))}, the gate's whole captured output`);
  const failing = failingStepSections(text);
  if (failing) refusal.failing = failing;
  const reds = failingTestsFrom(text);
  if (reds.length > 0) refusal.reds = reds;
}

function durableLogNote(verifyLog) {
  assert(typeof verifyLog === "string" && verifyLog !== "", `the durable-log note is written for ${JSON.stringify(verifyLog)}, whose own directory holds every domain's TAP log`);
  const note = (
    `\nEvery domain's own TAP log — passing domains included — is kept under .sandcastle/logs/${basename(dirname(verifyLog))}/ ` +
    `(${basename(verifyLog)} there is the domains runner's merged TAP stream).`
  );
  assert(dirname(verifyLog) !== verifyLog, `the note points at the directory ${JSON.stringify(dirname(verifyLog))} rather than at the merged stream itself, which is only one of the logs kept there`);
  return note;
}

function domainLogsNote(domains) {
  assert(typeof domains === "string" && domains !== "", `the note points the repair session at ${JSON.stringify(domains)}, where every domain suite's own TAP log is kept`);
  assert(!domains.startsWith("/"), `the domain logs are kept under ${JSON.stringify(domains)}, a directory inside the tree's .sandcastle and never a path out of it`);
  return `\nEvery domain suite's own TAP log is kept under .sandcastle/logs/${domains}/ — the failing domain's per-test assertion text (the per-test assertion, the error, the timing) lives there, not in the captured tail above.`;
}

export function keepGateLog({ root, wt, logPath, refusal, verifyLog = null }) {
  assert(typeof logPath === "string" && logPath !== "", `the captured output at ${JSON.stringify(logPath)} is copied into the host tree so a repair session, which never mounts the worktree, can read it`);
  assert(refusal === null || refusal === undefined || typeof refusal === "object", `the gate's refusal filed as ${JSON.stringify(refusal?.detail)} only gains a log copy when there is a refusal to annotate`);
  if (!refusal) return refusal;
  const copy = copyGateLog({ root, logPath });
  if (!copy) return refusal;
  refusal.repair = `${refusal.repair}\nThe whole captured gate output is kept at .sandcastle/logs/${copy.kept} on the host — a repair session's sandbox does not mount it, so the failing steps' own output is carried with this refusal.`;
  annotateFailures(refusal, copy.text);
  if (verifyLog && existsSync(verifyLog)) {
    refusal.repair += durableLogNote(verifyLog);
    return refusal;
  }
  const domains = keepDomainLogs({ root, wt, stamp: logPath.split("/").pop().replace(/\.log$/, "") });
  if (domains) refusal.repair += domainLogsNote(domains);
  return refusal;
}

export function keepDomainLogs({ root, wt, stamp }) {
  assert(typeof wt === "string" && wt !== "", `the domain logs are read out of ${JSON.stringify(wt)}, the throwaway worktree the gate ran in`);
  assert(typeof stamp === "string" && stamp !== "", `the worktree's domain logs are kept as gate-${JSON.stringify(stamp)}.domains, beside the step that produced them`);
  const from = join(wt, ".sandcastle", "logs");
  let names = [];
  try {
    names = readdirSync(from).filter((n) => n.endsWith(".log"));
  } catch {
    return null;
  }
  if (names.length === 0) return null;
  try {
    const dir = join(root, ".sandcastle", "logs", `gate-${stamp}.domains`);
    mkdirSync(dir, { recursive: true });
    for (const n of names) copyFileSync(join(from, n), join(dir, n));
  } catch {
    return null;
  }
  return `gate-${stamp}.domains`;
}

export function gateStepRefusal({ repair, logPath, detail }) {
  assert(typeof repair === "string" && repair !== "", `the suite refusal says "${repair?.slice(0, 50)}" and carries the failing step's own output beneath it`);
  assert(typeof detail === "string" && detail !== "", `the refusal is filed as ${JSON.stringify(detail)}, which is the line the run's report attributes`);
  return { kind: "suite", repair, mergeErr: tailOf(logPath), detail };
}

export function depsStepRefusal({ r, gate, logPath, full }) {
  assert(typeof full === "string", `the host-tool gap is looked for in the dependency step's whole output (${JSON.stringify(String(full).slice(0, 40))}), not only its tail`);
  assert(Number.isInteger(gate.timeoutSecs), `the dependency step ran under the whole-tree gate's ${JSON.stringify(gate.timeoutSecs)}s bound, which is what the refusal names when it killed it`);
  const gap = hostToolGap(full);
  if (gap) return hostToolGapRefusal({ gap, logPath });
  return gateStepRefusal({
    repair:
      `provisioning the tree's declared dependencies for the whole-tree gate failed (the mirror's deps step, verify-local.sh --only deps --strict)${r.timedOut ? ` — killed at the hard ${gate.timeoutSecs}s bound` : ""} — the suite step cannot run without them, so the tree cannot be tested and nothing lands (fail closed). Captured output below.`,
    logPath,
    detail: `whole-tree gate dependency install failed: ${r.error ?? ""}`.trim(),
  });
}

export function installCacheDir(root, wt) {
  const lock = readFileSync(join(wt, "package-lock.json"));
  assert(lock.length > 0, `the cache key is hashed from ${JSON.stringify(join(wt, "package-lock.json"))}, which is what turns a changed lockfile into a cache miss`);
  const key = createHash("sha256").update(lock).update(`\n${process.platform}-${process.arch}`).digest("hex").slice(0, 32);
  const dir = join(root, ".scratch", "npm-ci-cache", key);
  assert(dir.startsWith(join(root, ".scratch")), `the cache for this lockfile and platform lives at ${JSON.stringify(dir)}, under the tree's own .scratch and never beside it`);
  return dir;
}

const depsArgv = ["bash", ".github/scripts/verify-local.sh", "--only", "deps", "--strict"];

export const WARM_COMMAND = "node afk-run/src/afksync/afksync-mergedtree.mjs";

export function cacheMissRefusal({ cache }) {
  assert(typeof cache === "string" && cache !== "", `the miss names ${JSON.stringify(cache)}, the cache directory this lockfile would have to be warmed into`);
  const refusal = gateStepRefusal({
    repair: `no cached dependencies for this lockfile (${cache}) — the sync never downloads. Run \`${WARM_COMMAND}\` on the host, then re-run the sync; the commits stay on afk/staging.`,
    logPath: null,
    detail: `whole-tree gate dependency cache miss: ${cache}`,
  });
  assert(refusal.mergeErr === "" || typeof refusal.mergeErr === "string", `a cache miss carries ${JSON.stringify(refusal.mergeErr)} of captured output; there is no step to have run, so the refusal names the warm command instead`);
  return refusal;
}

async function seedFromCache({ wt, gate, logPath, cache }) {
  assert(typeof cache === "string" && cache !== "", `the seeded dependencies are copied from ${JSON.stringify(cache)}, which the host warmed — the sync never downloads`);
  assert(Number.isInteger(gate.timeoutSecs), `the seeded tree still runs the deps step under the gate's ${JSON.stringify(gate.timeoutSecs)}s bound`);
  const target = join(wt, "node_modules");
  if (!existsSync(join(cache, "node_modules"))) return false;
  try {
    copyTree(join(cache, "node_modules"), target);
  } catch {
    rmSync(target, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
    return false;
  }
  const deps = await runGateCommand({ cwd: wt, argv: depsArgv, timeoutSecs: gate.timeoutSecs, logPath });
  if (deps.r.status === 0) return true;
  rmSync(target, { recursive: true, force: true });
  rmSync(cache, { recursive: true, force: true });
  return false;
}

export async function installMergedDeps({ wt, gate, logPath, root = null, out = null }) {
  assert(typeof wt === "string" && wt !== "", `the dependencies are provisioned in ${JSON.stringify(wt)}, the throwaway worktree the whole-tree gate judges`);
  assert(Number.isInteger(gate.timeoutSecs), `the dependency step runs under the whole-tree gate's ${JSON.stringify(gate.timeoutSecs)}s bound`);
  if (!gate.cacheDeps) return null;
  const cache = root && existsSync(join(wt, "package-lock.json")) ? installCacheDir(root, wt) : null;
  if (!cache) {
    const deps = await runGateCommand({ cwd: wt, argv: depsArgv, timeoutSecs: gate.timeoutSecs, logPath });
    return deps.r.status === 0 ? null : depsStepRefusal({ r: deps.r, gate, logPath, full: deps.full });
  }
  if (await seedFromCache({ wt, gate, logPath, cache })) {
    out?.write("==> The AFK run's sync: dependencies cached (lockfile unchanged).\n");
    return null;
  }
  return cacheMissRefusal({ cache });
}

const SAFEINSTALL = [resolve(import.meta.dirname, "..", "..", "bin", "lib", "safeinstall.sh"), resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "safeinstall.sh")].find(existsSync);

export function cacheState(root) {
  assert(typeof root === "string" && root !== "", `the dependency cache is looked up under ${JSON.stringify(root)}, the tree whose lockfile keys it`);
  if (!existsSync(join(root, "package-lock.json"))) return { cache: null, hit: true };
  const cache = installCacheDir(root, root);
  assert(typeof cache === "string" && cache.length > 0, `the tree's lockfile keys the dependency cache at ${JSON.stringify(cache)}`);
  return { cache, hit: existsSync(join(cache, "node_modules")) };
}

export function missLine(cache) {
  assert(typeof cache === "string" && cache !== "", `the miss line names ${JSON.stringify(cache)}, the cache the host has to warm before the sync can gate`);
  const line = `no cached dependencies for this lockfile (${cache}) — the AFK run never downloads. Run \`${WARM_COMMAND}\` on the host first.`;
  assert(line.length > cache.length, `the miss line is the cache ${JSON.stringify(cache)} plus the command that warms it, and never the path on its own`);
  return line;
}

export function warmCache(root, { argv = ["bash", SAFEINSTALL, "host", "ci", "--no-audit", "--no-fund", "--loglevel=error"] } = {}) {
  assert(typeof root === "string" && root !== "", `the cache is keyed for ${JSON.stringify(root)} and warmed from that tree's own lockfile`);
  assert(Array.isArray(argv) && argv.length > 0, `the warm runs ${JSON.stringify(argv?.[0])} in a throwaway directory, never inside the tree it warms for`);
  const { cache } = cacheState(root);
  if (!cache) return { ok: true, cache: null };
  const parent = dirname(cache);
  mkdirSync(parent, { recursive: true });
  const tmp = mkdtempSync(join(parent, ".tmp-"));
  try {
    for (const f of ["package.json", "package-lock.json"]) copyFileSync(join(root, f), join(tmp, f));
    const r = spawnSync(argv[0], argv.slice(1), { cwd: tmp, stdio: "inherit" });
    if (r.status !== 0 || !existsSync(join(tmp, "node_modules"))) throw new Error(`dependency warm failed (status ${r.status})`);
    rmSync(cache, { recursive: true, force: true });
    renameSync(tmp, cache);
    return { ok: true, cache };
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    return { ok: false, cache, error: e.message };
  }
}

export function warmCacheCli(args, root, err) {
  assert(Array.isArray(args), `the warm CLI reads ${JSON.stringify(args)}, where --check reports the cache's state without warming it`);
  assert(typeof err === "object" && err !== null, `the CLI writes what it decided to ${JSON.stringify(typeof err)}, so a --check exit code is backed by a line the operator can read`);
  if (args[0] === "--check") {
    const s = cacheState(root);
    if (s.hit) return 0;
    err.write(`${missLine(s.cache)}\n`);
    return 1;
  }
  const r = warmCache(root);
  err.write(r.ok ? `dependency cache warm: ${r.cache}\n` : `warm failed: ${r.error}\n`);
  return r.ok ? 0 : 1;
}

if (process.argv[1] === import.meta.filename) process.exit(warmCacheCli(process.argv.slice(2), process.cwd(), process.stderr));
