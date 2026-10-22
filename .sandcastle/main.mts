import { run, pi } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { startupGuard } from "./afklock.mjs";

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
  // Git credential (ADR-0012): none — the fine-grained PAT (GH_TOKEN, via the
  // runner env) rides the helper baked into the image at build time.
];

// #189 launch-time guard: the shared sync preflight (bin/lib/afksync.sh
// --preflight — the launcher's checks exec'd, ONE definition of dirty/
// mid-merge/detached/locked, never a TypeScript reimplementation) plus the
// single-flight lock (.sandcastle/afk.lock — mkdir-atomic, mtime heartbeat,
// stale takeover) so no second AFK run can sync concurrently — closing the
// direct-main.mts hole from the 2026-10-22 21:20 incident, where the
// launcher's preflight was simply skipped. A refusal prints the named repair
// and exits non-zero; the lock is released on every exit path (exit / SIGINT
// / SIGTERM traps inside the module) or goes stale and is taken over. The
// lock blocks only a second AFK run; interactive sessions are policy
// (AGENTS.md), not something a lock can or should police. Note: afkslice.sh
// regenerates main.mts on installer re-runs, so this wiring lives in git
// (pinned by test/afklock.test.mjs) and must be re-applied after a re-render
// — the same rule the #18 guard already lives under.
await startupGuard({ repoRoot: resolve(import.meta.dirname, "..") });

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
