import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { interactive } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { DEFAULT_STORE_DIR, startProxyLifecycle } from "./proxylifecycle/proxylifecycle.mjs";
import { loadForwards, planEnv } from "./forwards.mjs";
import { startVmGuard } from "./vmguard.mjs";
import assert from "node:assert/strict";

function forwardedFor(planned: Record<string, string>, githubRw: unknown): Record<string, string> {
  assert(!githubRw || typeof githubRw === "object", `forwardedFor was told the credential-proxy store handed over ${JSON.stringify(githubRw)} in place of a read-write GitHub token, and the branch below drops GH_TOKEN from the container's environment on the strength of that value alone — anything truthy that is not a token hands the session no GitHub credential and no proxy to reach one through`);
  if (!githubRw) {
    console.error("WARNING: no read-write GitHub token in the credential-proxy store (github-rw.env) — this session falls back to the forwarded GH_TOKEN in its env; create the token (#1011) to keep GitHub credentials out of the container.");
    return planned;
  }
  const { GH_TOKEN: _held, ...rest } = planned;
  assert(!("GH_TOKEN" in rest), `forwardedFor held ${JSON.stringify(_held)} out of the container's environment because the credential-proxy store handed over a read-write token, and ${Object.keys(rest).length} of ${Object.keys(planned).length} variables still ride through — the token coming back in puts the credential the proxy exists to hold into the session`);
  return rest;
}

function withoutObsidianKey(planned: Record<string, string>, obsidian: unknown): Record<string, string> {
  assert(!obsidian || typeof obsidian === "object", `withoutObsidianKey was told an Obsidian sidecar is ${JSON.stringify(obsidian)} and drops OBSIDIAN_API_KEY on the strength of that value alone — anything truthy that is not a running sidecar leaves the container without the key and nothing to route the call to`);
  if (!obsidian) return planned;
  const { OBSIDIAN_API_KEY: _held, ...rest } = planned;
  assert(!("OBSIDIAN_API_KEY" in rest), `withoutObsidianKey held ${JSON.stringify(_held)} out because an Obsidian sidecar is running to route the call, and ${Object.keys(rest).length} of ${Object.keys(planned).length} variables still ride through — the ambient key coming back in lets the container reach the API directly instead of the sidecar that holds it`);
  return rest;
}

function sessionForwards(planned: Record<string, string>, lifecycle: { githubRw?: unknown; obsidian?: { env?: Record<string, string> } | null; egressLog?: { env?: Record<string, string> } | null }): Record<string, string> {
  assert(typeof planned === "object" && planned !== null, `sessionForwards was handed ${JSON.stringify(planned)} as the forwarded environment the store declared, and forwardedFor destructures GH_TOKEN out of it before the sidecar env is merged — a value that is not an env map throws before the session starts and the operator gets a stack trace instead of the store's remedy`);
  const base = withoutObsidianKey(forwardedFor(planned, lifecycle.githubRw), lifecycle.obsidian);
  const forwards = { ...base, ...lifecycle.obsidian?.env, ...lifecycle.egressLog?.env };
  assert(forwards.GH_TOKEN === base.GH_TOKEN, `sessionForwards merged the sidecar and egress environments over ${JSON.stringify(base)} and GH_TOKEN came out as ${JSON.stringify(forwards.GH_TOKEN)} where the credential decision left it at ${JSON.stringify(base.GH_TOKEN)} — an environment a sidecar declares would otherwise overwrite whether the container is trusted with the GitHub token at all`);
  assert(!("OBSIDIAN_API_KEY" in forwards) || !lifecycle.obsidian, `sessionForwards handed ${JSON.stringify(Object.keys(forwards))} to the container while an Obsidian sidecar is running, and the ambient key is only meant to reach a session with no sidecar to route the call — the key coming back in lets the container reach the API directly`);
  return forwards;
}

export class SessionRefusal extends Error {
  constructor(message) {
    assert(typeof message === "string" && message.length > 0, `the session refusal carries ${JSON.stringify(message)} as the reason the launch stops, and the entry prints it before it exits — an empty one stops the launch with a status and nothing said`);
    super(message);
    this.name = "SessionRefusal";
    assert(this instanceof SessionRefusal, `the refusal built from ${JSON.stringify(message)} came back as ${JSON.stringify(this?.name)} rather than a SessionRefusal, and the rendered entry recognises it by type before it exits 1 — anything else reaches the operator as an unexplained throw`);
  }
}

async function lifecycleCleanup(vmGuard: { stop(): void } | undefined, proxy: { lifecycle: { teardown(): Promise<void> }; plan: { toDelete: string[] } }, ambientSnapshot: Record<string, string | undefined>, sessionFailed: boolean): Promise<void> {
  const { lifecycle, plan: proxyPlan } = proxy;
  assert(typeof lifecycle.teardown === "function", `lifecycleCleanup was handed a proxy lifecycle whose teardown is ${JSON.stringify(lifecycle.teardown)} in place of a callable — the guard's stop and the teardown share one protected region, and a lifecycle without a callable teardown leaves the network, config and sidecar running after the session ends`);
  assert(Array.isArray(proxyPlan.toDelete), `lifecycleCleanup was handed a plan whose toDelete is ${JSON.stringify(proxyPlan.toDelete)} in place of a list — the restore loop iterates it, and a non-array restores nothing, leaving names the session deleted still gone`);
  if (vmGuard) assert(typeof vmGuard.stop === "function", `lifecycleCleanup was handed a guard handle whose stop is ${JSON.stringify(vmGuard.stop)} in place of a callable — a missing handle is fine (the guard never started), but a handle that cannot stop leaks the VM past the session`);
  let cleanupError: unknown;
  let cleanupFailed = false;
  try {
    try {
      vmGuard?.stop();
    } finally {
      await lifecycle.teardown();
    }
  } catch (err) {
    cleanupFailed = true;
    cleanupError = err;
  }
  for (const name of proxyPlan.toDelete) {
    if (ambientSnapshot[name] !== undefined) process.env[name] = ambientSnapshot[name];
  }
  if (cleanupFailed) {
    if (sessionFailed) console.error(`WARNING: proxy lifecycle cleanup failed after the session: ${cleanupError}`);
    else throw cleanupError;
  }
}

export async function runSession({
  agent,
  imageName,
  mounts,
  passthroughEnv,
  hooks,
  initialPrompt,
}: {
  agent: unknown;
  imageName: string;
  mounts: unknown[];
  passthroughEnv: Record<string, string>;
  hooks: unknown;
  initialPrompt: string;
}) {
  const FORWARDS = await loadForwards();
  assert(typeof FORWARDS === "object", `runSession read ${JSON.stringify(FORWARDS)} out of the credential-proxy store's forwards.env, and every key below is a variable the container is allowed to see — a value that is not an env map has no keys, so a store that is populated reads as an empty one and the session exits before the remedy prints`);
  if (!Object.keys(FORWARDS).length) {
    const remedy = "ERROR: no forwards in the credential-proxy store (" + join(process.env.RPI_PROXY_STORE_DIR ?? DEFAULT_STORE_DIR, "forwards.env") + ") — the store is the one credential source; run bin/bootstrap-store.sh (fresh host) or bin/migrate-proxy-stage1.sh (an old .sandcastle/.env), then relaunch bin/tui.sh.";
    console.error(remedy);
    throw new SessionRefusal(remedy);
  }
  const proxyPlan = planEnv({ declared: Object.keys(FORWARDS), forwards: FORWARDS });
  assert(typeof proxyPlan === "object", `runSession planned ${JSON.stringify(Object.keys(FORWARDS))} declared forwards through planEnv and got ${JSON.stringify(proxyPlan)} back, and forwarded and toDelete are read off that plan for the container's environment and for what the process must unset — a plan that is not an object starts a session whose credentials were never resolved`);
  const proxyLifecycle = await startProxyLifecycle({ githubRw: true, obsidian: true, internalNetwork: true, egressLog: { image: imageName, probe: { log: (egressLine: string) => console.error(`EGRESS: ${egressLine}`) } } });
  let vmGuard: ReturnType<typeof startVmGuard> | undefined;
  const ambientSnapshot: Record<string, string | undefined> = { ...process.env };
  let failed = false;
  let failure: unknown;
  try {
    const githubRw = proxyLifecycle.githubRw;
    const forwarded = sessionForwards(proxyPlan.forwarded, proxyLifecycle);
    const VMGUARD_LOG = join(dirname(fileURLToPath(import.meta.url)), "logs", "vmguard.log");
    vmGuard = startVmGuard({
      network: proxyLifecycle.network,
      logPath: VMGUARD_LOG,
      warn: (line: string) => console.error(`WARNING: ${line}`),
    });
    for (const name of proxyPlan.toDelete) delete process.env[name];
    await interactive({
      name: "pi-tui",
      agent,
      branchStrategy: { type: "head" },
      sandbox: docker({ imageName, mounts: [...mounts, ...(githubRw?.mounts ?? [])], network: proxyLifecycle.network }),
      hooks,
      env: { ...passthroughEnv, ...forwarded, ...(githubRw?.env ?? {}) },
      ...(initialPrompt ? { prompt: initialPrompt } : {}),
    });
  } catch (err) {
    failed = true;
    failure = err;
  }
  await lifecycleCleanup(vmGuard, { lifecycle: proxyLifecycle, plan: proxyPlan }, ambientSnapshot, failed);
  if (failed) throw failure;
}
