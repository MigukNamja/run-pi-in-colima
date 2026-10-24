import { run, pi } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { startupGuard } from "./afklock.mjs";
import { endOfRunSync, STAGING_BRANCH } from "./afksync.mjs";

// Security guard (docs/specs/install-refactor.md §6, ADR-0002): host env
// values must NEVER reach the container — keys come only from
// .sandcastle/.env (resolveEnv reads the file first). Deleting these
// kills the only leak path: an empty .env value falling through to an
// inherited host variable. One delete per copied provider's key (#91),
// derived from the same parse the installer gates with — plus GH_TOKEN.
delete process.env.GREENPT_API_KEY;
delete process.env.KAPITSA_API_KEY;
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

// #188 branch strategy: sandcastle commits onto afk/staging INSIDE its
// worktree and never touches the host tree — the host-side merge is ours
// (endOfRunSync below), so upstream's bare-catch SyncError (stderr
// swallowed, mattpocock/sandcastle#1053) is never reached.
let runResult;
try {
  runResult = await run({
    agent: AFK_AGENT,
    maxIterations: 20,
    branchStrategy: { type: "branch", branch: STAGING_BRANCH },
    sandbox: docker({ imageName: "sandcastle:run-pi-in-colima-afk", mounts: configMounts }),
    promptFile: "./.sandcastle/prompt.md",
  });
} catch (err) {
  // Catch path (#188): run() wraps Effect.runPromise and rethrows, so a
  // release failure AFTER a successful run rejects and discards the result
  // (upstream mattpocock/sandcastle#1048). Reconcile from the staging
  // branch instead: commits ahead of the launcher's pinned base
  // (AFKREPORT_BASE, exported by the launcher since #188) sync by the same
  // path — and this path NEVER deletes the branch, success or not: the run
  // still failed, and the human inspects what survived.
  console.error(`AFK run rejected: ${err?.message ?? err}`);
  endOfRunSync({ repoRoot: resolve(import.meta.dirname, ".."), deleteOnSuccess: false });
  process.exit(1);
}

// Errored-turn guard (#18, local mitigation for upstream #17): pi exits 0
// even when the final model turn errored (e.g. 401 from a present-but-invalid
// key), so run() would report success for a run that did nothing. Inspect the
// LAST assistant message of the captured session; an errored turn sets the
// flag — the EXIT is deferred until after the end-of-run sync (#188: pre-#188
// the merge happened inside run(), so an errored-turn exit still had its
// commits on main; now the sync is ours and must run in every resolve path).
// Removable once pi fixes print-mode exit semantics.
let erroredTurn = false;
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
          console.error(`AFK guard: final model turn errored (${entry.message.errorMessage ?? "unknown"}) — exiting 1 after the sync (see #17/#18).`);
          erroredTurn = true;
        }
        break;
      }
    }
  }
} catch {
  // The guard must never break a healthy run; diagnostics live in the session log.
}

// End-of-run sync (#188): the shared preflight AGAIN (a tree dirtied during
// the run is the incident's exact shape), then `git merge --ff-only
// afk/staging` with stderr captured — never upstream's swallowed SyncError.
// On success the staging branch is deleted, only after the merge landed
// (the #162 ordering); on refusal the failure is classified (dirty /
// mid-merge / locked / detached via the module's own named repair, non-ff
// from the merge's captured stderr) and printed as a compact guide — the
// runner never stashes, resets, or aborts on its own. The run-end report
// itself stays launcher-side (#181: it appends after both tee chains drain,
// which only the launcher can order), reading base..HEAD — it never reads
// the staging branch, so the branch delete here cannot starve it. Evidence
// keys on the REAL ref (afk/staging via rev-parse), never run()'s header
// string (the incident's two-temp-names mismatch).
const syncResult = endOfRunSync({ repoRoot: resolve(import.meta.dirname, ".."), deleteOnSuccess: true });
if (syncResult.outcome === "refused") process.exit(1);
if (erroredTurn) process.exit(1);
