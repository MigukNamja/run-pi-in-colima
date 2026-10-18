# ADR-0003: AFK = pruned stock Sandcastle posture

**Status:** Accepted · 2026-10-17 · map #1, tickets #6/#7 · amended 2026-10-18: `maxIterations` 3 → 20 (per-run AFK throughput)

## Context

The bespoke `bin/afk-init-repo.sh` had grown its own generated worker, vendored prompt templates, hand-rolled gh `LIST_CMD`/`CLOSE_CMD` wiring, a runtime gh installer, and a host-key fallback — all maintained against a package that natively supports pi (`pi(model, options?)` is a first-class `AgentProvider`; stock `init --agent pi` already substitutes constructors and model strings).

## Decision

The AFK scaffold is the stock `sandcastle init` output plus exactly **one parameterization pass** (thinking-as-model-suffix, `maxIterations: 20`, `branchStrategy: merge-to-head`, `docker({imageName})`, the ADR-0002 security guard, and the #18 errored-turn exit guard — the sole non-stock-syntax item, see below). "Pruned stock" means precisely: init output, minus all bespoke machinery, plus the enumerated pass — every pass item is a stock sandcastle/pi option (the #18 guard is the single deliberate exception: a post-`run()` session inspection that exits non-zero when the final model turn errored, mitigating upstream #17); no other deviation exists. Everything bespoke is deleted, including `bin/afk-init-repo.sh` itself. AFK defaults to the stock `github-issues` tracker, whose `ISSUE_TRACKER_TOOLS` snippet apt-installs gh — the only gh the AFK image carries.

## Consequences

- Near-zero bespoke AFK code to maintain; upstream upgrades track automatically.
- Deliberately dropped conveniences (agent can compensate): `copyToWorktree: ["node_modules"]`, the `npm install` hook, runtime gh caching.
- The zero-prompts contract is met by defaults, not by suppressing failure: a missing image or key aborts loudly.
- `--template` survives for AFK only (stock pass-through); the bespoke template directory dies.
