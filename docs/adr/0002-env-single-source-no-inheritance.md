# ADR-0002: `.env` single source with active no-inheritance guards

**Status:** Accepted · 2026-10-17 · map #1, tickets #6/#9 · amended 2026-10-18, issue #24 (single provisioning), issue #38 (GH_TOKEN always required) · amended 2026-10-19, spec provider-generic-scaffold #89, docs #94 (the one exemption from derivation)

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

## Amendment (2026-10-19, spec [provider-generic-scaffold](../specs/provider-generic-scaffold.md) #89, docs #94): the one exemption from derivation

The provider-generic build replaced the hardcoded key list above with a **derivation**: every copied provider that declares a `${…}` reference contributes one required name, computed from the provider name as `<PROVIDER>_API_KEY`, exactly (duplicates refused, so provider→key stays injective; a non-canonical reference fails loudly). Clauses 1 and 2 above survive as amended by #24 — validation still runs immediately after flag parsing, before any writes, `--yes` never bypasses it, and both runner boundaries still delete every required name from `process.env` — with two corrections a future reader must not "fix":

- **`GH_TOKEN` is the one name exempt from derivation.** It is never computed from a provider, is required for every provisioning regardless of the copied provider set, and is checked separately with byte-identical wording (the #38 contract). A provider declaring `${GH_TOKEN}` as its key reference is refused by the naming rule, not absorbed into it.
- **`GREENPT_API_KEY` is required only when a copied provider actually declares it.** The 2026-10-18 amendment's "both keys are required for every provisioning" reflects the one-provider world that #24 shipped; the requirement now follows the copied set, and a repo whose host config has no GreenPT entry provisions without it. The single-source rule — `.env` is the only source, write-once, 0600, never inherited — is untouched, and remains the reason the derivation stops at key names and never writes the file.
