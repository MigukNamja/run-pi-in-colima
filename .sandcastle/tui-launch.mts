import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { interactive } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { DEFAULT_STORE_DIR, startProxyLifecycle } from "./proxylifecycle/proxylifecycle.mjs";
import { loadForwards, planEnv } from "./forwards.mjs";
import { startVmGuard } from "./vmguard.mjs";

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
  const proxyLifecycle = await startProxyLifecycle();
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
      sandbox: docker({ imageName, mounts, network: proxyLifecycle.network }),
      hooks,
      env: { ...passthroughEnv, ...proxyPlan.forwarded },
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
