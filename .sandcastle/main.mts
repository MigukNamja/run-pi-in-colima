import { run, pi } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { startupGuard } from "./afklock.mjs";
import { runQueue } from "./afkqueue.mjs";
import { startProxyLifecycle } from "./proxylifecycle.mjs";
import { loadForwards } from "./forwards.mjs";

delete process.env.GREENPT_API_KEY;
delete process.env.KAPITSA_API_KEY;
delete process.env.TENSORX_API_KEY;
const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";
delete process.env.GH_TOKEN;
delete process.env.TAILSCALE_AUTHKEY;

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


const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");

const AFK_FORWARDS = await loadForwards({ exclude: ["TAILSCALE_AUTHKEY"] });
const PROXY = await startProxyLifecycle();
let queueResult;
try {
  queueResult = await runQueue({
  repoRoot: resolve(import.meta.dirname, ".."),
  run,
  agent: AFK_AGENT,
  sandbox: docker({ imageName: "sandcastle:run-pi-in-colima-afk", mounts: configMounts, network: PROXY.network }),
  maxIterations: 20,
  ghToken: AFK_GH_TOKEN,
  env: AFK_FORWARDS,
  });
} finally {
  await PROXY.teardown();
}
process.exit(queueResult.exitCode);
