import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { RECONCILE_MIN_GIT, hostToolGap, hostToolGapRefusal, git } from "./afksync-base.mjs";
import { runGateCommand } from "./afksync-bounded.mjs";
import { failingStepSections, tailOf } from "./afksync-gatelog.mjs";
import { failingTestsFrom, nonFfRepair } from "./afksync-refusal.mjs";
import { versionAtLeast } from "./afksync-suitecfg.mjs";
import { copyTree } from "./afksync-copytree.mjs";

export function checkCapability({ root, gate }) {
  const version = (gate.gitVersion ?? git(["--version"], root).stdout ?? "").trim();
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
  const mt = git(["merge-tree", "--write-tree", "HEAD", branch], root);
  if (mt.status === 1) {
    return {
      tree: null,
      refusal: {
        kind: "non-ff",
        repair: nonFfRepair(hostBranch, branch),
        mergeErr: mt.stderr.trim() || "merge-tree reported a conflict between the two sides.",
        detail: mt.stderr.trim() || "merge-tree conflict",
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
        detail: mt.stderr.trim(),
      },
    };
  }
  return { tree: (mt.stdout || "").split("\n")[0].trim(), refusal: null };
}

function copyGateLog({ root, logPath }) {
  try {
    const dir = join(root, ".sandcastle", "logs");
    const path = join(dir, `gate-${logPath.split("/").pop()}`);
    mkdirSync(dir, { recursive: true });
    const text = readFileSync(logPath, "utf8");
    writeFileSync(path, text);
    return { kept: path.split("/").pop(), text };
  } catch {
    return null;
  }
}

function annotateFailures(refusal, text) {
  const failing = failingStepSections(text);
  if (failing) refusal.failing = failing;
  const reds = failingTestsFrom(text);
  if (reds.length > 0) refusal.reds = reds;
}

function durableLogNote(verifyLog) {
  return (
    `\nEvery domain's own TAP log — passing domains included — is kept under .sandcastle/logs/${basename(dirname(verifyLog))}/ ` +
    `(${basename(verifyLog)} there is the domains runner's merged TAP stream).`
  );
}

function domainLogsNote(domains) {
  return `\nEvery domain suite's own TAP log is kept under .sandcastle/logs/${domains}/ — the failing domain's per-test assertion text (the per-test assertion, the error, the timing) lives there, not in the captured tail above.`;
}

export function keepGateLog({ root, wt, logPath, refusal, verifyLog = null }) {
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
  const from = join(wt, ".sandcastle", "logs");
  let names = [];
  try {
    names = readdirSync(from).filter((n) => n.endsWith(".log"));
  } catch {
    return null;
  }
  if (names.length === 0) return null;
  const dir = join(root, ".sandcastle", "logs", `gate-${stamp}.domains`);
  try {
    mkdirSync(dir, { recursive: true });
    for (const n of names) copyFileSync(join(from, n), join(dir, n));
  } catch {
    return null;
  }
  return `gate-${stamp}.domains`;
}

export function gateStepRefusal({ repair, logPath, detail }) {
  return { kind: "suite", repair, mergeErr: tailOf(logPath), detail };
}

export function depsStepRefusal({ r, gate, logPath, full }) {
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
  const key = createHash("sha256").update(lock).update(`\n${process.platform}-${process.arch}`).digest("hex").slice(0, 32);
  return join(root, ".scratch", "npm-ci-cache", key);
}

const depsArgv = ["bash", ".github/scripts/verify-local.sh", "--only", "deps", "--strict"];

export const WARM_COMMAND = "node afk-run/src/afksync/afksync-mergedtree.mjs";

export function cacheMissRefusal({ cache }) {
  return gateStepRefusal({
    repair: `no cached dependencies for this lockfile (${cache}) — the sync never downloads. Run \`${WARM_COMMAND}\` on the host, then re-run the sync; the commits stay on afk/staging.`,
    logPath: null,
    detail: `whole-tree gate dependency cache miss: ${cache}`,
  });
}

async function seedFromCache({ wt, gate, logPath, cache }) {
  if (!existsSync(join(cache, "node_modules"))) return false;
  try {
    copyTree(join(cache, "node_modules"), join(wt, "node_modules"));
  } catch {
    rmSync(join(wt, "node_modules"), { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
    return false;
  }
  const deps = await runGateCommand({ cwd: wt, argv: depsArgv, timeoutSecs: gate.timeoutSecs, logPath });
  if (deps.r.status === 0) return true;
  rmSync(join(wt, "node_modules"), { recursive: true, force: true });
  rmSync(cache, { recursive: true, force: true });
  return false;
}

export async function installMergedDeps({ wt, gate, logPath, root = null, out = null }) {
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
  if (!existsSync(join(root, "package-lock.json"))) return { cache: null, hit: true };
  const cache = installCacheDir(root, root);
  return { cache, hit: existsSync(join(cache, "node_modules")) };
}

export function missLine(cache) {
  return `no cached dependencies for this lockfile (${cache}) — the AFK run never downloads. Run \`${WARM_COMMAND}\` on the host first.`;
}

export function warmCache(root, { argv = ["bash", SAFEINSTALL, "host", "ci", "--no-audit", "--no-fund", "--loglevel=error"] } = {}) {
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
