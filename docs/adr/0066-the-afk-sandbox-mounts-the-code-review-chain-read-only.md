# ADR-0066: the AFK sandbox mounts the code-review chain read-only, and the launcher refuses to start without it

**Status:** Accepted · 2026-11-17 · #716 (every AFK attempt at #678 ended with "no `code-review` skill tool is available") · supersedes ADR-0009 decision 4 · relates ADR-0009 (the registry is mounted, not baked), ADR-0016 (no code comments — the why lives here)

The review gate refuses a committed session as `unreviewed` unless a successful `skill` call for `code-review` appears in the stream. ADR-0009 decision 4 kept the AFK slice out of the registry ("the headless loop does not dispatch subagents"). The gate broke that premise and no link of the chain — skill tool, `code-review` SKILL.md, `subagent` extension, `reviewer` agent — existed in the sandbox.

## Decision

1. **The four links are mounted read-only from the host**: `skill-tool.ts` and `subagent/` from the host tree's `.sandcastle/.pi/extensions`, `code-review/` from `~/.agents/skills`, `reviewer.md` from `~/.pi/agent/agents`. Mounted, not vendored: ADR-0009's drift argument stands, and one registry means a night and an interactive session review by the same rules.
2. **A missing source refuses the sandbox** (`reviewChainMounts`), and `bin/afk.sh` runs `--check-review-chain` before launch, so an absent link never burns a ticket's attempts.
3. **The gate accepts only a skill load from `/home/agent/.agents/skills/code-review/SKILL.md`**, the path the mount provides.

## Consequences

- ADR-0009 decision 4 no longer holds for AFK; decisions 1–3 (mounted, never baked or scaffolded) are unchanged.
- The mounts are read-only, so a session cannot rewrite its own reviewer.
- Host skill drift is accepted and visible; the container side was verified by the #716 probe, not by this ADR.
