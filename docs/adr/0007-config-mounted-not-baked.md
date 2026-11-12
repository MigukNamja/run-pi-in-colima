# ADR-0007: Config is mounted, not baked — models.json and advisor.json leave the image

**Status:** Accepted · 2026-10-19 · companions: [ADR-0006](0006-copy-all-providers.md) (what the copied provider set is) · [ADR-0004](0004-launchers-live-in-bin.md) (launchers own the run-time rebuild) · [GLOSSARY.md](../../GLOSSARY.md)

## Context

Both images baked the scaffold's config: `models.json` via `COPY` (in the interactive Dockerfile's build context *before* the expensive network layers, and as an injected block in `Dockerfile.afk`), `advisor.json` via an installer-generated COPY block. Two costs followed. First, **every provider or advisor edit forced an image rebuild** — the build-if-needed hash inputs included both config files, so editing a base URL (or saving `/advisor-settings` and re-provisioning) paid for a full rebuild including the `pi install` of 7 extensions and the fd/rg/uv downloads. Second, `models.json` was a **git object despite being derived**: the installer regenerates it from the host's `~/.pi/agent/models.json` on every provision, so a tracked copy churned `M` on every host provider edit, invited hand edits that the next provision silently overwrote, and carried a dead `.gitignore` entry.

The delivery concern was real but narrower than it looked: rebuilds are hash-gated, not per-run; the actual cost was pinning config bytes into the hashed inputs.

## Decision

**Neither image contains config; both launchers stage it at container start.** The provisioned `models.json` and `advisor.json` are bind-mounted read-only by the launcher at a neutral in-container path (`/home/agent/.sandcastle-config/` — it must live under `/home/agent`, the sandbox home, because single-file mount parents are validated against it) and a small **baked entrypoint wrapper** (`/usr/local/bin/sandcastle-entrypoint.sh`, rendered from `bin/lib/tpl/entrypoint.sh.tpl`, on both images' ENTRYPOINT) copies them into `/home/agent/.pi/agent/` before `exec "$@"`. Sandcastle starts containers with no command override, so the wrapper always runs and the image CMD (`sleep infinity`) survives.

1. **Permissions differ by writer.** `models.json` lands `444`: pi core never writes it (only `auth.json`), so read-only states "nothing in the sandbox may rewrite the provider set". `advisor.json` stays writable: the advisor extension reads it at call time, so an in-container edit applies immediately, but the change is **ephemeral** — it dies with the container; the host and repo copies are only ever written by the user (provision re-copies from the host). *(Narrowed 2026-11-12 by [ADR-0050](0050-the-advisor-pick-is-promoted-on-the-launch-path.md): one sanctioned exception — an `/advisor-models` pick is promoted at the next interactive launch or provision. A hand edit that does not go through the command stays ephemeral.)*
2. **Build inputs shrink to (Dockerfile, entrypoint script)** per image — interactive and AFK alike, install time and launch time. A provider or advisor edit costs **zero rebuilds** and takes effect on the next launch; the re-provisioning report's consequence line says exactly that. `--skip-build` loses its models warning (there is nothing it could warn about).
3. **Untracked, regenerated.** Both staged files leave git (`git rm --cached`, `.gitignore` entries, and an in-installer migration that untracks provisioned repos on re-run). They are derived artifacts; the host config is the source of truth.
4. **Missing config degrades, never crashes the image.** No advisor mount → the repo-owned advisor extension defaults. No models mount → the container starts with no provider config; the launchers pre-check the staged file and fail fast with the remedy (`run bin/init-repo.sh`), and both runners' parameterized guard re-checks it in-process. The AFK smoke test's credential re-check now gates what will be **mounted** (same copy-all shapes as ADR-0006) — the byte-compare of a baked file is gone ("trust the mount": the smoke verifies the wrapper, the writable pi dir, and that nothing config-ish is baked).
5. **Known edges, documented not fixed:** a live TUI container keeps the old inodes until its next launch (the mount is per-container); a standalone `docker run` without the mounts starts with no config (the wrapper tolerates it); a legacy image's stale baked copies are overwritten by the wrapper on first boot of a new image.

## Consequences

- Provider/advisor edits are launch-cheap and rebuild-free — the interactive rebuild trap (config COPY before the network layers) is structurally gone, not merely reordered.
- One uniform delivery path for both slices replaces two divergent COPY mechanisms (context file + injected block); the parameterization pass gains item 6 (config staging), the install-time verification PAT list grows with it.
- Repo clones no longer carry provider configuration; a fresh clone provisions before it launches (the launcher's existence check says so), and tests that asserted the live file's shape run over synthetic fixtures.
- `advisor.json` edits inside the sandbox are a conscious trade: convenient, ephemeral, and clearly labeled; keeping one requires the host file + re-provision.
