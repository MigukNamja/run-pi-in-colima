# ADR-0002: `.env` single source with active no-inheritance guards

**Status:** Accepted · 2026-10-17 · map #1, tickets #6/#9

## Context

Sandcastle's `resolveEnv` falls back to `process.env[key]` whenever a `.env` file value is empty (per-key). The old AFK script's non-empty placeholder (`PASTE_DEDICATED_GREENPT_KEY_HERE`) silently defeated the fallback and would have been sent to the API as a literal key; meanwhile docs instructed `export GREENPT_API_KEY=…`, and `--greenpt-key` put secrets in shell history. The user requires, for security, that host env values are **never** inherited.

## Decision

`.sandcastle/.env` (0600, gitignored, write-once from the canonical `.env.example`) is the only source for `GREENPT_API_KEY` and `GH_TOKEN`:

1. Validation (immediately after flag parsing, before any writes) dies on empty/missing/`PASTE_*` values; required keys: `GREENPT_API_KEY` (both modes), `GH_TOKEN` (AFK; interactive only with the github-issues tracker). `--yes` does not bypass.
2. Both runner boundaries delete the two vars from `process.env` — generated `tui.mts` (interactive) and AFK `main.mts` (item 5 of the parameterization pass) — so the dist fallback has nothing to fall back to.
3. All `export` instructions are removed from docs and scripts; `--greenpt-key` and `--use-host-key` flags are removed.

## Consequences

- Fail-closed: an emptied `.env` yields *no key* — pi/gh error at request time rather than silently using a host key.
- The dist-level fallback becomes unreachable while validation + guards hold; it is documented, not patched (no upstreaming).
- Keys never appear in shell history, build args, or image layers.
