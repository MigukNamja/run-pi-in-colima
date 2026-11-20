import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { RECONCILE_MIN_GIT, hostToolGap, hostToolGapRefusal, git } from "./afksync-base.mjs";
import { runGateCommand } from "./afksync-bounded.mjs";
import { tailOf } from "./afksync-gatelog.mjs";
import { failingTestsFrom, nonFfRepair } from "./afksync-refusal.mjs";
import { versionAtLeast } from "./afksync-suitecfg.mjs";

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

export function keepGateLog({ root, wt, logPath, refusal, verifyLog = null }) {
  if (!refusal) return refusal;
  let kept = null;
  let text = "";
  try {
    const dir = join(root, ".sandcastle", "logs");
    const path = join(dir, `gate-${logPath.split("/").pop()}`);
    mkdirSync(dir, { recursive: true });
    text = readFileSync(logPath, "utf8");
    writeFileSync(path, text);
    kept = path.split("/").pop();
  } catch {
    return refusal;
  }
  refusal.repair = `${refusal.repair}\nThe whole captured gate output is kept at .sandcastle/logs/${kept} — the throwaway worktree that produced it is already removed.`;
  const reds = failingTestsFrom(text);
  if (reds.length > 0) refusal.reds = reds;
  const durable = verifyLog ? existsSync(verifyLog) : false;
  if (durable) {
    refusal.repair =
      `${refusal.repair}\nEvery domain's own TAP log — passing domains included — is kept under .sandcastle/logs/${basename(dirname(verifyLog))}/ ` +
      `(${basename(verifyLog)} there is the domains runner's merged TAP stream).`;
  }
  const domains = durable ? null : keepDomainLogs({ root, wt, stamp: logPath.split("/").pop().replace(/\.log$/, "") });
  if (domains) {
    refusal.repair = `${refusal.repair}\nEvery domain suite's own TAP log is kept under .sandcastle/logs/${domains}/ — the failing domain's per-test assertion text (the per-test assertion, the error, the timing) lives there, not in the captured tail above.`;
  }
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

function storeInstallCache({ cache, wt }) {
  const parent = dirname(cache);
  let tmp = null;
  try {
    mkdirSync(parent, { recursive: true });
    tmp = mkdtempSync(join(parent, ".tmp-"));
    cpSync(join(wt, "node_modules"), join(tmp, "node_modules"), { recursive: true });
    rmSync(cache, { recursive: true, force: true });
    renameSync(tmp, cache);
    return true;
  } catch {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    return false;
  }
}

const depsArgv = ["bash", ".github/scripts/verify-local.sh", "--only", "deps", "--strict"];

function installRefusal({ gate, logPath, inst }) {
  return gateStepRefusal({
    repair:
      `dependency install for the whole-tree gate failed${inst.r.timedOut ? ` (killed at the hard ${gate.timeoutSecs}s bound)` : ""} — the verify run cannot go host-side, so the tree cannot be tested and nothing lands (fail closed). Captured output below.`,
    logPath,
    detail: `whole-tree gate install failed: ${inst.r.error ?? ""}`.trim(),
  });
}

async function seedFromCache({ wt, gate, logPath, cache }) {
  if (!existsSync(join(cache, "node_modules"))) return false;
  try {
    cpSync(join(cache, "node_modules"), join(wt, "node_modules"), { recursive: true });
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

async function installFresh({ wt, gate, logPath, cache }) {
  const inst = await runGateCommand({ cwd: wt, argv: gate.installArgv, timeoutSecs: gate.timeoutSecs, logPath });
  if (inst.r.status !== 0) return { refusal: installRefusal({ gate, logPath, inst }) };
  const deps = await runGateCommand({ cwd: wt, argv: depsArgv, timeoutSecs: gate.timeoutSecs, logPath });
  if (deps.r.status !== 0) return { refusal: depsStepRefusal({ r: deps.r, gate, logPath, full: deps.full }) };
  return { stored: cache ? storeInstallCache({ cache, wt }) : false };
}

export async function installMergedDeps({ wt, gate, logPath, root = null, out = null }) {
  if (!Array.isArray(gate.installArgv) || gate.installArgv.length === 0) return null;
  const cache = root && existsSync(join(wt, "package-lock.json")) ? installCacheDir(root, wt) : null;
  if (cache && (await seedFromCache({ wt, gate, logPath, cache }))) {
    out?.write("==> The AFK run's sync: dependencies cached (lockfile unchanged), no install.\n");
    return null;
  }
  const fresh = await installFresh({ wt, gate, logPath, cache });
  if (fresh.refusal) return fresh.refusal;
  out?.write(`==> The AFK run's sync: dependencies installed${fresh.stored ? ", cached for the next landing" : ""}.\n`);
  return null;
}
