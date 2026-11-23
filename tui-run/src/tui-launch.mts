import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { interactive } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { DEFAULT_STORE_DIR, startProxyLifecycle } from "./proxylifecycle/proxylifecycle.mjs";
import { loadForwards, planEnv } from "./forwards.mjs";
import { startVmGuard } from "./vmguard.mjs";

function forwardedFor(planned: Record<string, string>, githubRw: unknown): Record<string, string> {
  if (!githubRw) {
    console.error("WARNING: no read-write GitHub token in the credential-proxy store (github-rw.env) — this session falls back to the forwarded GH_TOKEN in its env; create the token (#1011) to keep GitHub credentials out of the container.");
    return planned;
  }
  const { GH_TOKEN: _held, ...rest } = planned;
  return rest;
}

function withoutObsidianKey(planned: Record<string, string>, obsidian: unknown): Record<string, string> {
  if (!obsidian) return planned;
  const { OBSIDIAN_API_KEY: _held, ...rest } = planned;
  return rest;
}

function sessionForwards(planned: Record<string, string>, lifecycle: { githubRw?: unknown; obsidian?: { env?: Record<string, string> } | null; egressLog?: { env?: Record<string, string> } | null }): Record<string, string> {
  const base = withoutObsidianKey(forwardedFor(planned, lifecycle.githubRw), lifecycle.obsidian);
  return { ...base, ...lifecycle.obsidian?.env, ...lifecycle.egressLog?.env };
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
  if (!Object.keys(FORWARDS).length) {
    console.error("ERROR: no forwards in the credential-proxy store (" + join(process.env.RPI_PROXY_STORE_DIR ?? DEFAULT_STORE_DIR, "forwards.env") + ") — the store is the one credential source; run bin/bootstrap-store.sh (fresh host) or bin/migrate-proxy-stage1.sh (an old .sandcastle/.env), then relaunch bin/tui.sh.");
    process.exit(1);
  }
  const proxyPlan = planEnv({ declared: Object.keys(FORWARDS), forwards: FORWARDS });
  const proxyLifecycle = await startProxyLifecycle({ githubRw: true, obsidian: true, internalNetwork: true, egressLog: { image: imageName, probe: { log: (l: string) => console.error(l) } } });
  const githubRw = proxyLifecycle.githubRw;
  const forwarded = sessionForwards(proxyPlan.forwarded, proxyLifecycle);
  const VMGUARD_LOG = join(dirname(fileURLToPath(import.meta.url)), "logs", "vmguard.log");
  let vmGuard: ReturnType<typeof startVmGuard> | undefined;
  const ambientSnapshot: Record<string, string | undefined> = { ...process.env };
  try {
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
  } finally {
    vmGuard?.stop();
    await proxyLifecycle.teardown();
    for (const name of proxyPlan.toDelete) {
      if (ambientSnapshot[name] !== undefined) process.env[name] = ambientSnapshot[name];
    }
  }
}
