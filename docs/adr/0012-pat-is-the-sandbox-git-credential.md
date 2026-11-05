# ADR-0012: The fine-grained PAT is the sandbox's only git credential

**Status:** Accepted · 2026-10-21 · supersedes [ADR-0008](0008-deploy-key-in-sandbox.md) (the in-sandbox SSH deploy key — removed whole: asset set, preflight module, transport) · amends [ADR-0002](0002-env-single-source-no-inheritance.md) (the `.env` carrier now feeds git too, not just the API) · resolves the provisioning blocker where the ADR-0008 SSH identity probe (`dk_host_identity`) refused to provision whenever SSH to github.com was unavailable or misconfigured — a failure mode with no remaining purpose, since nothing consumes SSH any more · [amended by ADR-0020](0020-sandbox-credentials-behind-credential-proxy.md) (git moves behind the per-sandbox credential proxy via `url.insteadOf`; the baked helper retires at ADR-0020 stage 2 — until then this ADR remains the operating git-credential mechanism)

## Context

ADR-0008 put a read-write deploy key in the sandbox so the agent could push, while `GH_TOKEN` (a repo-scoped fine-grained PAT) covered only the GitHub API — deploy keys cannot call it. That split bought a narrower credential at the price of a second credential class with its own failure surface: a generated asset set (`.sandcastle/ssh/`), a launcher preflight (`bin/lib/deploykey.sh`), an SSH host-identity assertion that ran a live `ssh git@github.com` probe at install time, and an SSH transport into the container.

The owner has since collapsed the model: **GitHub access is fine-grained PATs over HTTPS, exclusively.** SSH deploy keys are abandoned — on the host as well as in the sandbox. What remained of ADR-0008's machinery was pure liability:

- The install-time `dk_host_identity` probe hard-failed provisioning whenever SSH to github.com was unreachable or the host key was absent — `ERROR: cannot verify … (ssh exit 255): git@github.com: Permission denied (publickey)`. A credential that no longer exists was blocking credentials that do.
- The asset set is a private-key copy on disk and a mount into every container — attack surface proportional to a credential the architecture no longer uses.
- The PAT, properly scoped, can do everything the split model did: API calls (Issues) *and* git over HTTPS (Contents) — one credential, one carrier (`.sandcastle/.env`), one gate (the existing key gate), zero SSH.

## Decision

The repo-scoped fine-grained PAT (`GH_TOKEN`, from `.sandcastle/.env`) is the sandbox's **one** git credential, over HTTPS. The deploy-key architecture is removed, not disabled.

### §1 — Carrier and helper (baked at build, credential-free)

Both Dockerfiles install a credential helper at build time as a real script, `/usr/local/bin/git-credential-sandcastle` (`0755`), registered system-wide (`git config --system credential.helper sandcastle`). The helper:

- answers only the `get`/`fill`/empty operations (`store`/`erase` are no-ops — nothing to persist, the token lives in the env);
- exits silently when `GH_TOKEN` is unset or empty — a missing or under-scoped token fails the request fast (`GIT_TERMINAL_PROMPT=0` keeps it from hanging an interactive prompt no one can answer inside a non-interactive container);
- answers **only** for `host=github.com` — the PAT is a github.com credential, and a helper that answered every host would hand it to any remote a run points at;
- prints `username=x-access-token` / `password=$GH_TOKEN`.

The helper is installed **credential-free**: it reads `GH_TOKEN` from the environment at git-invocation time (the value arrives via Sandcastle's `.sandcastle/.env` → container env chain). No secret is baked into any image layer; the Dockerfile and image hashes stay as secretless as before. The layer runs **before** the `USER` switch (it writes `/etc/gitconfig`) and **after** the apt layer (it runs `git`). Chain order makes shadowing impossible for github.com: git queries system → global → local helpers in that order and takes the first credential found, and the system-level helper answers first for `github.com`; for any other host it exits silently, so a user-added helper (global/local) still gets its chance.

### §2 — SSH→HTTPS URL rewrites, fetch and push

Four system `url.<base>.insteadOf` rewrites map every SSH-shaped github.com URL to HTTPS — `git@github.com:`, `git@github.com/`, `ssh://git@github.com/`, `ssh://git@github.com:22/` → `https://github.com/`. This keeps an inherited SSH-shaped `origin` working without a rewrite of the stored remote: `insteadOf` applies to fetch, push, *and* submodule URLs, so no separate `pushInsteadOf` is needed. Note what this does *not* do: the stored origin still reads SSH after the rewrite (the rewrite is applied at URL-resolution time, not persisted). The legacy `git://` and plain-`http://` github.com forms are deliberately not rewritten — nothing emits them, and silently upgrading `http://` would be a policy decision this ADR does not make.

The rewrites cover the standard shapes. A host checkout whose origin uses a bespoke `github-<repo>` SSH alias (as this repo's historically did) is *not* covered by prefix matching — such a checkout must re-point `origin` at its HTTPS URL. That is host-side hygiene, not a sandbox concern: the sandbox never sees the alias.

### §3 — Removal

- `bin/lib/deploykey.sh` and `test/deploykey.test.mjs` are deleted; the launchers no longer preflight any credential asset (the key gate's `.env` checks already cover `GH_TOKEN`).
- `bin/init-repo.sh` no longer classifies a host key, probes SSH, or writes `.sandcastle/ssh/`. A legacy asset set left by a pre-ADR-0012 provision is **left in place, not deleted** — never destroy user-machine state destructively; the installer points at it (`rm -rf .sandcastle/ssh`) and moves on. Nothing mounts it; it is inert.
- `.sandcastle/ssh/` leaves the runner mount lists (both `tui.mts` shapes). The root/`.sandcastle` ignore entries for `ssh/` stay: the emitter never deletes, so repos that already carry the line keep ignoring their leftovers, and fresh provisions simply never create the directory.

### §4 — Blast radius (what replaces ADR-0008's argument)

ADR-0008's core claim was that a repo-scoped deploy key narrows the sandbox's blast radius versus a wide PAT. That trade is reversed, not forgotten: the sandbox's real blast radius is now exactly the PAT's scope, so the scoping discipline moves entirely onto the token page. The required shape is unchanged from ADR-0008 §5 — **fine-grained, Repository access: only this repository** — with one deliberate widening: **Contents: Read *and* write**, because git push now rides this same token (the deploy key's old job). That widening must be stated for what it is, not softened: `Contents: write` does not add a git-only capability — the same principal can now also **write file contents through the API** (create/update/delete files via `gh api`), so the PAT alone now covers every mutation the old split model split across two credentials. Issues: Read and write and Actions: Read-only stand as before. The installer's scope-class report (prefix-only classification, warn-by-name on account-wide classes, never refuse) is unchanged in mechanics and now guards the *whole* credential, not the one sitting beside a narrow key.

Consequence accepted, as in ADR-0008: the sandbox **can** push, so the morning review is procedural (discipline), not structural.

### §5 — Token kinds (carried forward)

The kind taxonomy and its source of truth are unchanged: `github_pat_` = fine-grained (the only repo-scoped kind; the prefix cannot see the *selection* — confirm on the token page, #140), `ghp_`/`gho_`/`ghu_`/`ghs_` = account-wide classes, warned by name and never blocking. The `.env.example` block documents the ADR-0012 permission set.

## Consequences

- **Provisioning can no longer fail on SSH.** The blocker this ADR resolves — `dk_host_identity` refusing an otherwise-valid provision because `ssh git@github.com` exits 255 — is gone with the module that ran it. Provisioning depends on: a parsed `models.json`, the required keys in `.sandcastle/.env` (0600, including `GH_TOKEN`), and docker. Nothing probes the network.
- **All users' images rebuild once.** Both Dockerfiles changed (helper layer + rewrites + `GIT_TERMINAL_PROMPT=0`), so the build-input hashes move — the known, accepted cost documented in the templategolden header. The goldens and the ADR-0010 stamp constants are re-blessed in the same commit.
- **One credential to rotate.** Host-side key rotation (docs/specs/deploy-key-rotation.md) is moot for the sandbox; the PAT is rotated on the token page and pasted into `.sandcastle/.env` — a value swap, no key material, no registration ceremony.
- **AFK smoke test now proves the credential wiring.** `bin/afk.sh`'s post-build smoke test runs the helper matrix inside the image (github.com answered, foreign hosts silent, helper registered, rewrites present) — the integration gate the offline suite cannot perform.
- **The ADR-0008 record stands.** It is retained unmodified below its supersession banner; this ADR is the correction, not an erasure.

## Amendment (2026-11-05, #357): the PAT's carrier is the store's forwards.env

`.sandcastle/.env` is deleted; `GH_TOKEN` lives in the credential-proxy store's `forwards.env` (`~/.sandcastle-secrets/forwards.env`, 0600, ADR-0020) and reaches the container through the same forwards chain as every other supplied value. Rotation is unchanged in kind: a value swap in `forwards.env`.
