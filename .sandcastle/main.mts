import { run, pi } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { startupGuard } from "./afklock.mjs";
import { runQueue } from "./afkqueue.mjs";
import { parseEnvText, startProxyLifecycle } from "./proxylifecycle.mjs";
import { loadForwards, planEnv } from "./forwards.mjs";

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

if (!existsSync(".sandcastle/.env")) {
  console.error("ERROR: .sandcastle/.env missing — the names-only credential manifest is required launch input in proxy mode; run bash test/e2e/flip-wizard.sh or bin/init-repo.sh, then re-run bin/afk.sh.");
  process.exit(1);
}
const AFK_FORWARDS = await loadForwards({ exclude: ["TAILSCALE_AUTHKEY"] });
const AFK_PLAN = planEnv({
  declared: Object.keys(parseEnvText(readFileSync(".sandcastle/.env", "utf8"))),
  forwards: AFK_FORWARDS,
  exclude: ["TAILSCALE_AUTHKEY"],
});
if (AFK_PLAN.undeclared.length) {
  console.error("credential-proxy: dropping " + AFK_PLAN.undeclared.join(", ") + " from the injection — supplied by the store but not declared in .sandcastle/.env; add NAME= lines to the manifest or remove them from the store's forwards.env");
}
const PROXY = await startProxyLifecycle();
const AFK_AMBIENT_SNAPSHOT = { ...process.env };
for (const name of AFK_PLAN.toDelete) delete process.env[name];
let queueResult;
try {
  mkdirSync(resolve(import.meta.dirname, "..", ".sandcastle", "outbox"), { recursive: true });
  queueResult = await runQueue({
  repoRoot: resolve(import.meta.dirname, ".."),
  run,
  agent: AFK_AGENT,
  sandbox: docker({ imageName: "sandcastle:run-pi-in-colima-afk", mounts: [...configMounts, { hostPath: ".sandcastle/outbox", sandboxPath: "/home/agent/outbox" }], network: PROXY.network }),
  maxIterations: 20,
  ghToken: AFK_GH_TOKEN,
  env: AFK_PLAN.forwarded,
  });
} finally {
  await PROXY.teardown();
  for (const name of AFK_PLAN.toDelete) {
    if (AFK_AMBIENT_SNAPSHOT[name] !== undefined) process.env[name] = AFK_AMBIENT_SNAPSHOT[name];
  }
}
process.exit(queueResult.exitCode);
