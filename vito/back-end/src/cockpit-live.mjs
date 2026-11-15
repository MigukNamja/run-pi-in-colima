import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_MODEL } from "../../orchestrator/src/default-model.mjs";
import { isDiscoveryRunner, piModelCatalog, unavailableCatalog } from "./models.mjs";
import { replyJson } from "./cockpit-http.mjs";

function repoFacts(repoRoot) {
  let branch = null;
  let remote = null;
  try {
    const head = readFileSync(join(repoRoot, ".git", "HEAD"), "utf8").trim();
    const ref = /^ref: (.+)$/.exec(head);
    branch = ref ? ref[1].replace(/^refs\/heads\//, "") : head.slice(0, 12);
  } catch {}
  try {
    const config = readFileSync(join(repoRoot, ".git", "config"), "utf8");
    const origin = config.indexOf('[remote "origin"]');
    if (origin >= 0) {
      const url = /^\s*url\s*=\s*(\S+)\s*$/m.exec(config.slice(origin));
      remote = url ? url[1] : null;
    }
  } catch {}
  return { branch, remote };
}

export function liveHealth(ctx) {
  const repo = repoFacts(ctx.config.repoRoot);
  const modelsJson = ctx.config.modelsStorePath;
  const modelsReady = existsSync(modelsJson);
  return {
    version: ctx.version,
    runtimeId: ctx.runtimeId,
    repoRoot: ctx.config.repoRoot,
    repo: { root: ctx.config.repoRoot, branch: repo.branch, remote: repo.remote },
    checks: [
      modelsReady
        ? { name: "pi", available: true, version: "vito orchestrator (spawn-one)" }
        : { name: "pi", available: false, hint: `run bin/init-repo.sh to provision ${modelsJson}` },
      ctx.gitVersion !== null
        ? { name: "git", available: true, version: ctx.gitVersion }
        : { name: "git", available: false, hint: "git is not on the steward's PATH" },
    ],
    defaultRunner: "pi",
    forge: repo.remote ? { kind: "github", available: true } : null,
    capabilities: {
      localHandoff: false,
      terminal: false,
      designMode: false,
      followups: false,
      singleProject: true,
      automations: false,
      webhooks: false,
      dispatch: false,
      tokenMetrics: false,
      tokenUsageMetrics: false,
      costMetrics: false,
    },
    projects: [{ id: "default", name: "default" }],
    bootProject: "default",
    steward: { pid: process.pid, since: ctx.startedAt, uptimeSeconds: Math.round((Date.now() - ctx.startedAtMs) / 1000) },
    activeRunId: ctx.supervisor.activeRunId ?? null,
  };
}

export function liveProviderStatus(ctx) {
  const ready = ctx.supervisor.startReadiness();
  return {
    providers: [
      ready.ok
        ? { provider: "pi", status: "connected", enabled: true }
        : { provider: "pi", status: "disconnected", enabled: true, hint: ready.reason },
    ],
  };
}

export function liveConfig() {
  return {
    baseBranch: "main",
    defaultRunner: "pi",
    systemPrompt: null,
    branchNaming: null,
    defaultModels: { pi: DEFAULT_MODEL },
    modelsLocked: false,
    maxParallel: 1,
    memoryLimitMb: null,
    worktreeRetention: 0,
    liveTitleUpdates: null,
    reviewGate: null,
    profile: null,
    taskWorkspace: "worktree",
    landing: null,
    landingBlocked: null,
    requiredChecks: [],
    defaultSkill: null,
    askSkill: null,
    teamSkills: false,
  };
}

export function answerModels(res, url, ctx) {
  const runner = url.searchParams.get("runner") ?? "";
  if (!isDiscoveryRunner(runner)) {
    return replyJson(res, 400, { error: `runner '${runner}' has no host model discovery` });
  }
  if (runner !== "pi") {
    return replyJson(res, 200, unavailableCatalog(runner, `${runner} has no host installation on this machine`));
  }
  return replyJson(res, 200, piModelCatalog(ctx.config.modelsStorePath));
}
