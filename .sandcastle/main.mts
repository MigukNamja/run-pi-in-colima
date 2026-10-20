import { run, pi } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { existsSync } from "node:fs";

// Security guard (docs/specs/install-refactor.md §6, ADR-0002): host env
// values must NEVER reach the container — keys come only from
// .sandcastle/.env (resolveEnv reads the file first). Deleting these
// kills the only leak path: an empty .env value falling through to an
// inherited host variable. One delete per copied provider's key (#91),
// derived from the same parse the installer gates with — plus GH_TOKEN.
delete process.env.GREENPT_API_KEY;
delete process.env.TENSORX_API_KEY;
delete process.env.GH_TOKEN;

// Config staging (ADR-0007): the provisioned config is mounted read-only
// at /home/agent/.sandcastle-config/ and the image's ENTRYPOINT wrapper
// copies it into /home/agent/.pi/agent/ at container start — nothing
// config-ish is baked, so provider/advisor edits take effect on the next
// launch without a rebuild. models.json is required (fail fast with the
// remedy); advisor.json is optional (pi-advisor-flow defaults without it).
if (!existsSync(".sandcastle/models.json")) {
  console.error("ERROR: .sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).");
  process.exit(1);
}
const configMounts = [
  { hostPath: ".sandcastle/models.json", sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true },
  ...(existsSync(".sandcastle/advisor.json")
    ? [{ hostPath: ".sandcastle/advisor.json", sandboxPath: "/home/agent/.sandcastle-config/advisor.json", readonly: true }]
    : []),
  // Git credential (ADR-0008): this repo's read-write deploy key + the
  // generated ssh_config/known_hosts, mounted read-only at /home/agent/.ssh.
  { hostPath: ".sandcastle/ssh", sandboxPath: "/home/agent/.ssh", readonly: true },
];

// Blank template: customize this to build your own orchestration.
// Run this with: npx tsx .sandcastle/main.mts
// Or add to package.json scripts: "sandcastle": "npx tsx .sandcastle/main.mts"

const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");

const runResult = await run({
  agent: AFK_AGENT,
  maxIterations: 20,
  branchStrategy: { type: "merge-to-head" },
  sandbox: docker({ imageName: "sandcastle:run-pi-in-colima-afk", mounts: configMounts }),
  promptFile: "./.sandcastle/prompt.md",
});

// Errored-turn guard (#18, local mitigation for upstream #17): pi exits 0
// even when the final model turn errored (e.g. 401 from a present-but-invalid
// key), so run() would report success for a run that did nothing. Inspect the
// LAST assistant message of the captured session and exit non-zero when its
// stopReason is "error". Removable once pi fixes print-mode exit semantics.
try {
  const lastIteration = runResult.iterations[runResult.iterations.length - 1];
  const rawSession = lastIteration?.sessionId
    ? await AFK_AGENT.sessionStorage?.readHostSession?.(process.cwd(), lastIteration.sessionId)
    : undefined;
  if (rawSession) {
    const sessionLines = rawSession.trimEnd().split("\n");
    for (let i = sessionLines.length - 1; i >= 0; i--) {
      let entry;
      try { entry = JSON.parse(sessionLines[i]); } catch { continue; }
      if (entry?.type === "message" && entry.message?.role === "assistant") {
        if (entry.message.stopReason === "error") {
          console.error(`AFK guard: final model turn errored (${entry.message.errorMessage ?? "unknown"}) — exiting 1 (see #17/#18).`);
          process.exit(1);
        }
        break;
      }
    }
  }
} catch {
  // The guard must never break a healthy run; diagnostics live in the session log.
}
