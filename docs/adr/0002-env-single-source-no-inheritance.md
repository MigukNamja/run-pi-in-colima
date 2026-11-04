# ADR-0002: `.env` single source with active no-inheritance guards

**Status:** Accepted · 2026-10-17 · map #1, tickets #6/#9 · amended 2026-10-18, issue #24 (single provisioning), issue #38 (GH_TOKEN always required) · amended 2026-10-19, spec provider-generic-scaffold #89, docs #94 (the one exemption from derivation) · [amended by ADR-0020](0020-sandbox-credentials-behind-credential-proxy.md) (the carrier's key material moves host-side behind the credential proxy — `.env` ends up holding no secrets) · amended 2026-11-04, #337 (declared-name forwarding; the deletes and the forwards compose)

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

## Amendment (2026-10-20, [ADR-0008](0008-deploy-key-in-sandbox.md)): one secret travels as a file, not an env value

The sandbox's git credential is a private key, and a private key is the one secret this decision's carrier cannot hold well: `.env` is a shell-quoted `KEY=value` file, and the value `resolveEnv` hands to a process is an environment variable — where a multi-line PEM would be mangled by quoting, exposed to every child process, and scrubbed by the very `delete process.env.*` guard this ADR mandates. So exactly one secret is **classified as a file carrier**:

- **Location:** `.sandcastle/ssh/pi-deploy-key`, mode `0600`, inside a `0700` directory that is gitignored whole (`ssh/`). It is a **copy**, never a symlink, so the container cannot reach the host path it came from.
- **Rule unchanged:** single source, written only by `bin/init-repo.sh` from `~/.ssh/repos/<repo>_deploy_rw`, never inherited from the environment, never a literal in a generated file. `bin/lib/deploykey.sh` owns the classification (`exists · 0600 · OpenSSH PEM`) and both launchers refuse before an image build; `bin/lib/secretgate.sh`'s `deploy_key_literal_in` makes a committed key a provisioning failure.
- **Scope:** this is not a second carrier for provider keys or `GH_TOKEN` — those stay in `.env` under every clause above. A key declared as a file is refused by the same derivation that refuses a `${GH_TOKEN}` reference.

**Superseded 2026-10-21 ([ADR-0012](0012-pat-is-the-sandbox-git-credential.md)):** the file carrier is retired — the sandbox holds no key material, and the git credential rides the `GH_TOKEN` env value this ADR's core rule already carries. The carrier's failure surface (a PEM in an env var) is thereby moot: nothing multi-line travels any more.

## Amendment (2026-11-04, #337, with [ADR-0020](0020-sandbox-credentials-behind-credential-proxy.md)): declared names, not values, ride `.env` — the proxy store supplies the values

Once the credential proxy owns the values, `.env` changes role: it becomes a **name-only manifest** — credential names declared with empty values (`GH_TOKEN=`, `TAILSCALE_AUTHKEY=`) — and the store (`~/.sandcastle-secrets/forwards.env`, 0600; steered in tests via `RPI_PROXY_STORE_DIR`) supplies the values the runners forward into the container env at launch. Clauses 1 and 2 are **restated, not retired**, and a future reader must not "simplify" them away:

- **Clause 2's deletes are load-bearing again, for a new reason.** The dist `resolveEnv` fallback (`sandcastleEnv[key] || process.env[key]`, documented-not-patched) reads the *runner process* env for any declared-empty name the forwards map does not carry. The forwards override alone therefore cannot keep an excluded or unsupplied name out of the container: only the deletes can, because the container env is built exclusively from the resolved map's entries (the docker spawn emits `-e K=V` per entry of `effectiveEnv`; it never spreads host `process.env` — verified against the dist spawn site this amendment date). The two mechanisms are orthogonal and both required: **deletes own the fallback residual at the process-env layer; the forwards map owns the container values at the `options.env` layer** (`effectiveEnv = { ...env, ...options.env }` — applied after resolution, so it wins per key regardless). Concretely: both runners capture-then-delete `GH_TOKEN` (the #260 order — the host-side gh subprocess rides the captured token; `makeGh` injects it, never re-reads `process.env`), both runners delete `TAILSCALE_AUTHKEY` (AFK gains the delete in #337, making the #219 TUI-only ruling real — no host-side AFK consumer reads that name), and the provider-key deletes remain as the interim muzzle until #334's checked-keyless gate retires them.
- **The single-source rule splits by role, not by name.** `.env` remains the single source of the **declared requirement set** (which names the container may receive, enforced at the launcher by `env_check_forward_names`: a declared name with no value from either supply path — `.env` value or store forward — refuses the launch, and every supported entry point runs that gate). The store is the single source of **values** for forwarded names. Host env inheritance stays banned: with the deletes in place the dist fallback is unreachable exactly as clause 2 originally intended.
- **In-container sourcing must respect the manifest.** The interactive `pi-work` launcher sources an empty-filtered copy of `.env` (bare `KEY=` and `KEY=""` dropped) so the manifest's empty markers can never clobber the forwarded container values. Single-quoted `KEY=''` is outside the declared manifest form and is not filtered; the runbooks and `.env.example` document the convention.
- **Out of contract, affirmatively:** names declared in neither `.env` nor the store never reach the container — the spawn's `-e`-per-entry construction admits nothing else. Direct runner invocation (`npx tsx .sandcastle/main.mts`) bypasses the launcher gates and is out of contract, as it has always been; with the deletes restored even that path fails closed for declared-empty names (the fallback finds nothing in `process.env`).

**Migration state (dated, temporary — not architecture):** until the human-supervised #328 merge lands, the canonical tree for the de-keyed flow is the stage-1 clone (`secrets-stage1` worktree); the main tree remains pre-migration/legacy, its `.env` still carrying values under the pre-#337 model. The store's canonical path is `~/.sandcastle-secrets/` (provider keys in `provider-keys.env`, forward list in `forwards.env`). After the adoption flip this paragraph is historical record, not a standing claim.
