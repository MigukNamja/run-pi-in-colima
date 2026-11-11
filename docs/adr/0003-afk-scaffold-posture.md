# ADR-0003: AFK scaffold posture — stock base, deviations allowed

**Status:** Accepted · 2026-10-17 · map #1, tickets #6/#7 · amended 2026-10-18: `maxIterations` 3 → 20 (per-run AFK throughput) · amended 2026-11-09, #508: the dropped-conveniences list is reversed and the no-deviation constraint is lifted — an AFK session now provisions its own dependency tree inside the sandbox (`npm ci` per session through the stock hook seam), because a worktree starts with no dependency tree at all, and bespoke AFK code is permitted where a stock seam cannot serve. (Amended 2026-11-11, ADR-0049: the platform half of that reason is retired — a node_modules carrying one esbuild package per reading platform serves host and container at once; the per-session install stands on worktree isolation.) Evidence: six consecutive sessions spent a diagnosis plus an install on ten pre-existing reds. Failure posture: fail-soft with a named line — plain fail-closed was considered and rejected. Cost: registry egress plus a cold install per session.

## Context

The bespoke `bin/afk-init-repo.sh` had grown its own generated worker, vendored prompt templates, hand-rolled gh `LIST_CMD`/`CLOSE_CMD` wiring, a runtime gh installer, and a host-key fallback — all maintained against a package that natively supports pi (`pi(model, options?)` is a first-class `AgentProvider`; stock `init --agent pi` already substitutes constructors and model strings).

## Decision

The AFK scaffold began as the stock `sandcastle init` output plus exactly **one parameterization pass** (thinking-as-model-suffix, `maxIterations: 20`, `branchStrategy: merge-to-head`, `docker({imageName})`, the ADR-0002 security guard, and the #18 errored-turn exit guard — a post-`run()` session inspection that exits non-zero when the final model turn errored, mitigating upstream #17), minus all bespoke machinery: everything bespoke of the time was deleted, including `bin/afk-init-repo.sh` itself, and every pass item is a stock sandcastle/pi option. AFK defaults to the stock `github-issues` tracker, whose `ISSUE_TRACKER_TOOLS` snippet apt-installs gh — the only gh the AFK image carries.

Deviations from the stock base are permitted where a stock seam cannot serve the loop, and each deviation is bespoke code this repo maintains. The first (#508, 2026-11-09): the sandbox setup hook provisions the session's dependency tree inside the container through the stock `hooks.sandbox.onSandboxReady` seam — stock syntax carrying a repo-owned command.

## Consequences

- The worktree a session lands in always matches the runtime that will use it: the dependency tree is installed in-sandbox, per session. The install is cold — no warm npm cache exists (a bind-mounted cache or a seeded image layer is a later optimization, not a prerequisite).
- A registry outage no longer stops an invocation: fail-soft by the owner's decision (2026-11-09; plain fail-closed was considered and rejected), each session starts without its dependency tree, cannot pass the boundary suite gate, and lands nothing until the registry returns — the `AFK setup:` line in the run log is the signal, and a stop-after-first-failure guard is available later if that turns out to cost more than it saves.
- The zero-prompts contract is met by defaults, not by suppressing failure: a missing image or key aborts loudly.
- `--template` survives for AFK only (stock pass-through); the bespoke template directory dies.
