# ADR-0009: The agents registry is mounted, not baked — and never scaffolded

**Status:** Accepted · 2026-10-20 · resolves [#82](https://github.com/MigukNamja/run-pi-in-colima/issues/82) · companions: [ADR-0007](0007-config-mounted-not-baked.md) (config is mounted, not baked) · [ADR-0003](0003-afk-scaffold-posture.md) (AFK posture)

## Context

The subagent extension ships baked into the interactive image (`.pi/extensions/` → `COPY .pi/extensions/`), but its registry is not: `agents.ts` discovers agent definitions at exactly two places — `~/.pi/agent/agents` (user scope) and the nearest ancestor `.pi/agents` (project scope) — and the scaffold's `.sandcastle/.pi/agent/` holds only `AGENTS.md` + `APPEND_SYSTEM.md`, so `COPY .pi/agent/` ships no `agents/` directory either. Re-verified against the rebuilt image (`30091448…`): `discoverAgents` returns nothing at both scopes, every installed skill that dispatches subagents (`research`, `bug-hunter`, `code-review`, …) silently degrades to "the driving session did it", and the installer's host-copy step (models.json / advisor.json) carries no registry path. The skills directory solved the same shape years ago — `~/.agents/skills` is bind-mounted read-only — but skills are read by pi core from a well-known location, while agent definitions are read by the extension from pi's own config dir, which the start hook actively manages (it re-syncs loose extensions and copies `.sandcastle/.pi/agent/*.md` into `~/.pi/agent/` at every container start).

## Decision

**Mount the host registry read-only; never bake it; never scaffold it.** `tui.mts` binds the host's `~/.pi/agent/agents` read-only at `/home/agent/.pi/agent/agents` — the extension's user-scope discovery path, under the sandbox home like every mount parent (ADR-0007's constraint). `~/.pi/agent/agents` is thereby a **mounted class of file**, recorded here next to the skills-mount precedent: the host stays the single source of truth, edits apply on the next launch with zero rebuilds, and the sandbox sees a read-only view it cannot corrupt.

1. **Copy is rejected, twice over.** Baking or installer-copying the registry into the scaffold forks it — the host and repo copies drift the first time an agent definition is edited on either side — and `COPY` in the interactive Dockerfile makes every agent edit churn the image build hash, exactly the cost ADR-0007 removed for config. Mounting has neither cost.
2. **The scaffold gains no file.** With mount chosen, nothing is baked — so `.sandcastle/.pi/agent/` deliberately stays at two files. Anything an `.md` dropped there would be copied into the container's `~/.pi/agent/` by the start hook (the context-file re-sync), i.e. scaffolded "agent docs" would pollute pi's real config dir. The registry lives on the host and nowhere in the repo.
3. **Absence warns, never dies.** A registry-less host is legitimate (unlike `models.json`, which fails fast — a TUI without providers cannot run at all). The conditional mount stays, but the skip is loud: the launcher prints a warning naming the degraded skills (`research`, `bug-hunter`, `code-review`) and the remedy (author pi-shaped definitions in `~/.pi/agent/agents`, relaunch). The silent skip *was* the bug class.
4. **AFK slice stays out of scope (superseded by ADR-0066).** `main.mts` mounts neither skills nor agents (ADR-0003's scaffold posture); a registry without skills is useless there, and the headless loop does not dispatch subagents.
5. **Scope is provisioning only.** No agent definitions are authored in this repo; the owner confirmed the host registry is populated with pi-shaped definitions (Markdown + `name`/`description`/`tools`/`model` frontmatter).

## Consequences

- Subagent dispatch works in a freshly provisioned sandbox with zero image changes — the extension was already baked; only the mount was missing. `discoverAgents(cwd, "user")` returns the host registry's files, read-only.
- Agent edits on the host take effect on the next `bin/tui.sh` launch; no rebuild, no re-provision. A broken agent file on the host now surfaces inside the sandbox at runtime rather than at build time — the mounted-class trade, same as the skills mount.
- The launcher's warning is the only signal a registry-less host gets; the offline suite pins the mount block, the spread into `docker({ mounts })`, and the warning on both surfaces (`test/agentsregistry.test.mjs`), plus template == golden == live agreement.
- A live TUI container keeps the old mount until its next launch (per-container, like all sandcastle mounts).
