# ADR-0002: `.env` single source with active no-inheritance guards

**Status:** Accepted · 2026-10-17 · map #1, tickets #6/#9 · amended 2026-10-18, issue #24 (single provisioning), issue #38 (GH_TOKEN always required)

## Context

Sandcastle's `resolveEnv` falls back to `process.env[key]` whenever a `.env` file value is empty (per-key). The old AFK script's non-empty placeholder (`PASTE_DEDICATED_GREENPT_KEY_HERE`) silently defeated the fallback and would have been sent to the API as a literal key; meanwhile docs instructed `export GREENPT_API_KEY=…`, and `--greenpt-key` put secrets in shell history. The user requires, for security, that host env values are **never** inherited.

## Decision

`.sandcastle/.env` (0600, gitignored, write-once from the canonical `.env.example`) is the only source for `GREENPT_API_KEY` and `GH_TOKEN`:

1. Validation (immediately after flag parsing, before any writes) dies on empty/missing/`PASTE_*` values; required keys: `GREENPT_API_KEY` and `GH_TOKEN`, always (#24 — every provisioning ships the AFK slice). `--yes` does not bypass.
2. Both runner boundaries delete the two vars from `process.env` — generated `tui.mts` (interactive) and AFK `main.mts` (item 5 of the parameterization pass) — so the dist fallback has nothing to fall back to.
3. All `export` instructions are removed from docs and scripts; `--greenpt-key` and `--use-host-key` flags are removed.

## Consequences

- Fail-closed: an emptied `.env` yields *no key* — pi/gh error at request time rather than silently using a host key.
- The dist-level fallback becomes unreachable while validation + guards hold; it is documented, not patched (no upstreaming).
- Keys never appear in shell history, build args, or image layers.

## Amendment (2026-10-18, issues #24/#38)

The original decision text still carried the pre-#24 mode split: `GH_TOKEN` was described as required for AFK and "interactive only with the github-issues tracker". Since #24, provisioning is a single act that always ships the AFK slice, so **both keys are required for every provisioning** — the same rule the `.env` gate, spec §6 and the canonical template already enforce (the interactive/AFK distinction lives entirely with the launchers, not with the keys). This amendment retires the stale wording from the decision text; a reader following the docs can no longer be surprised by the hard gate. The committed `.sandcastle/.env.example` is regenerated from the canonical template by the installer's rewrite policy (#37), so stale wording in it cannot re-diverge.
