import { run, pi } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { startupGuard } from "./afklock.mjs";
import { runQueue } from "./afkqueue.mjs";

// Security guard (docs/specs/install-refactor.md §6, ADR-0002): host env
// values must NEVER reach the container — keys come only from
// .sandcastle/.env (resolveEnv reads the file first). Deleting these
// kills the only leak path: an empty .env value falling through to an
// inherited host variable. One delete per copied provider's key (#91),
// derived from the same parse the installer gates with — plus GH_TOKEN.
delete process.env.GREENPT_API_KEY;
delete process.env.KAPITSA_API_KEY;
delete process.env.TENSORX_API_KEY;
// #260: capture the tracker token BEFORE the ADR-0002 delete — the queue
// loop's own gh calls (the pick and the boundary closures) re-inject it
// per invocation, on the spawned process's env object only. process.env
// stays token-free (the container leak path above stays dead), the token
// never enters a prompt or the sandbox, and a missing host token still
// authenticates via the keyring.
const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";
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

export const template = true;

const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");

// #260 queue loop: one invocation = a sequence of one-ticket sessions, each
// followed by its boundary sync (afkqueue.mjs). The loop picks the lowest
// open ready-for-agent ticket host-side (gh), generates the per-session
// prompt, runs the agent on afk/staging in the sandbox, then boundary-syncs:
// a landed boundary derives closure from the `#N:` commit subjects that
// reached main and closes those issues with the merge sha (the agent never
// closes anything — a close must imply merged). A non-ff refusal schedules
// an absorb session (main merged INTO afk/staging) instead of stranding the
// run; every exit path prints the landed/skipped/absorbed/failed summary.
// Boundary + closure details live in afkqueue.mjs/afksync.mjs; the run-end
// report stays launcher-side (#181).
const queueResult = await runQueue({
  repoRoot: resolve(import.meta.dirname, ".."),
  run,
  agent: AFK_AGENT,
  sandbox: docker({ imageName: "sandcastle:run-pi-in-colima-afk", mounts: configMounts }),
  maxIterations: 20,
  ghToken: AFK_GH_TOKEN,
});
process.exit(queueResult.exitCode);
