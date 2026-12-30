import { SYNTHETIC_MODEL } from "./modelcatalog.mjs";

export const MODEL = SYNTHETIC_MODEL;

export const STOCK_MAIN = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

// Blank template: customize this to build your own orchestration.
// Run this with: npx tsx .sandcastle/main.mts
// Or add to package.json scripts: "sandcastle": "npx tsx .sandcastle/main.mts"

export const template = true;

await run({
  agent: pi("${MODEL}"),
  sandbox: docker(),
  promptFile: "./.sandcastle/prompt.md",
});
`;

export const EXPECTED_MAIN = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { startupGuard } from "./afklock.mjs";
import { runQueue } from "./afkqueue.mjs";
import { humanOnlySandbox } from "./humanonlymounts.mjs";
import { DEFAULT_STORE_DIR, startProxyLifecycle } from "./proxylifecycle/proxylifecycle.mjs";
import { loadForwards, planEnv } from "./forwards.mjs";
import { startVmGuard } from "./vmguard.mjs";

delete process.env.GREENPT_API_KEY;
delete process.env.TENSORX_API_KEY;
const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";
delete process.env.GH_TOKEN;
delete process.env.TAILSCALE_AUTHKEY;
delete process.env.OBSIDIAN_API_KEY;

if (!existsSync(".sandcastle/models.json")) {
  console.error("ERROR: .sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).");
  process.exit(1);
}
const configMounts = [
  { hostPath: ".sandcastle/models.json", sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true },
  ...(existsSync(".sandcastle/advisor.json")
    ? [{ hostPath: ".sandcastle/advisor.json", sandboxPath: "/home/agent/.sandcastle-config/advisor.json", readonly: true }]
    : []),
];

await startupGuard({ repoRoot: resolve(import.meta.dirname, "..") });


export const template = true;

const AFK_AGENT = pi(process.env.AFK_MODEL || "greenpt/${MODEL}:medium");

const AFK_FORWARDS = await loadForwards({ exclude: ["TAILSCALE_AUTHKEY", "OBSIDIAN_API_KEY"] });
if (!Object.keys(AFK_FORWARDS).length) {
  console.error("ERROR: no forwards in the credential-proxy store (" + join(process.env.RPI_PROXY_STORE_DIR ?? DEFAULT_STORE_DIR, "forwards.env") + ") — the store is the one credential source; run bin/bootstrap-store.sh (fresh host) or bin/migrate-proxy-stage1.sh (an old .sandcastle/.env), then re-run bin/afk.sh.");
  process.exit(1);
}
const AFK_PLAN = planEnv({
  declared: Object.keys(AFK_FORWARDS),
  forwards: AFK_FORWARDS,
  exclude: ["TAILSCALE_AUTHKEY", "OBSIDIAN_API_KEY"],
});
const PROXY = await startProxyLifecycle(process.env.AFK_INTERNAL_NETWORK === "0" ? {} : { internalNetwork: true, egressProbe: { image: "sandcastle:fixture-afk", log: console.log } });
const VMGUARD_LOG = join(import.meta.dirname, "logs", "vmguard.log");
let vmGuard;
const AFK_AMBIENT_SNAPSHOT = { ...process.env };
for (const name of AFK_PLAN.toDelete) delete process.env[name];
let queueResult;
let failed = false;
let failure;
let cleanupFailed = false;
let cleanupError;
try {
  vmGuard = startVmGuard({
  network: PROXY.network,
  logPath: VMGUARD_LOG,
  warn: (line: string) => console.error(\`WARNING: \${line}\`),
  });
  mkdirSync(resolve(import.meta.dirname, "..", ".sandcastle", "outbox"), { recursive: true });
  queueResult = await runQueue({
  repoRoot: resolve(import.meta.dirname, ".."),
  run,
  agent: AFK_AGENT,
  sandbox: humanOnlySandbox({ docker, tree: resolve(import.meta.dirname, ".."), imageName: "sandcastle:fixture-afk", mounts: [...configMounts, { hostPath: ".sandcastle/outbox", sandboxPath: "/home/agent/outbox" }], network: PROXY.network }),
  maxIterations: 10,
  ghToken: AFK_GH_TOKEN,
  env: AFK_PLAN.forwarded,
  gates: { suiteGate: null, shapeGate: null, deepGate: null, deepDefaults: null, baselineGate: null, probeGate: null, probeSandbox: null, gateStaging: null },
  });
} catch (err) {
  failed = true;
  failure = err;
} finally {
  try {
    try {
      vmGuard?.stop();
    } finally {
      await PROXY.teardown();
    }
  } catch (err) {
    cleanupFailed = true;
    cleanupError = err;
  }
  for (const name of AFK_PLAN.toDelete) {
    if (AFK_AMBIENT_SNAPSHOT[name] !== undefined) process.env[name] = AFK_AMBIENT_SNAPSHOT[name];
  }
  if (failed && cleanupFailed) console.error(\`WARNING: proxy lifecycle cleanup failed after the run: \${cleanupError}\`);
}
if (failed) throw failure;
if (cleanupFailed) throw cleanupError;
process.exit(queueResult.exitCode);
`;
