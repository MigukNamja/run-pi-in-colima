# ADR-0010: The pi-state freshness gate — drift-triggered, cache-defeating rebuilds follow the host's pi

**Status:** Accepted · 2026-10-21 · resolves [#153](https://github.com/MigukNamja/run-pi-in-colima/issues/153) · companions: [ADR-0007](0007-config-mounted-not-baked.md) (config is mounted, not baked — and never a build input) · [ADR-0004](0004-launchers-live-in-bin.md) (launchers own the run-time rebuild) · [GLOSSARY.md](../../GLOSSARY.md)

## Context

The interactive image bakes the 7 npm pi-packages via `pi install "npm:$p"` (bare ranges — they float to latest-matching at build time), and both images bake pi itself via `npm install -g @mariozechner/pi`. Docker's layer cache keys a layer on its **command string, never on registry state**, and the build-if-needed hash (ADR-0007: inputs = Dockerfile bytes + entrypoint.sh) cannot see the registry either. The result: an image whose Dockerfile never changes bakes pi and every package frozen at the version current on the last build day — the exact freeze #153 reports — and pi's own "Package Updates Available" banner reappears at every TUI launch with no honest remedy short of the manual `--rebuild`.

The tempting fix — add a `pi --version` probe to the hash inputs — is wrong twice. It changes the hash formula, invalidating every recorded `.image-build-hash` (all users rebuild once, for nothing), and it misplaces the concern: the manifest of installed versions is not an image *input* (nothing is copied from it into the context) but a *trigger*, so it belongs to the launch-time build gate, not the formula. ADR-0007's invariant survives untouched only if the signal rides beside the hash, not inside it.

## Decision

**A launch-side freshness signal beside the hash; drift takes the forced path.** One module owns the rule (`bin/lib/imagebuild.sh`, the same module that owns the hash): `pi_state_packages` parses the baked package names from the *rendered* Dockerfile's `pi install` loop (empty for `Dockerfile.afk` — the AFK image bakes no packages, so its manifest self-scopes to pi-core); `pi_state_manifest` resolves the host's `pi --version` plus each package's host-installed version from `~/.pi/agent/npm/node_modules/*/package.json`, recording `absent` for anything unresolvable (a host without pi on PATH yields a stable manifest that simply differs when pi appears — the signal degrades, never fails); `pi_state_fresh` compares against the state file; `pi_state_write` commits it.

The four build sites — installer (interactive + AFK) and both launchers — run the identical shape: compute the manifest; a build happens when the hash is stale **or** `pi_state_fresh` fails; the write of `.sandcastle/.pi-state[-afk]` happens only after the hash write (which itself happens only after a verified build). Drift routes through `image_build_maybe_forced IMG 1` — the cache-defeating, ID-verified forced path #153's Barrier B already shipped — because a cached rebuild would replay the frozen `pi install` layer and then record the new state, *hiding* the staleness it claims to fix. The recorded manifest is always the host state at build time, never the image's actual content; the invariant is "rebuild whenever host state ≠ host state at last build", so drift triggers exactly one rebuild per host change — no loop.

Deliberately not part of the signal: the package **list** is parsed from the rendered Dockerfile, so a host-side install/remove of a package the image doesn't bake changes nothing (the sandbox can't follow what isn't baked — that remains a separate gap); the parse is pinned against the real committed Dockerfile in the test suite so a template reshuffle surfaces as a red test, not silently-blind drift detection.

## Consequences

- A host `pi update` / `pi update --extensions` is followed at the next `bin/tui.sh` / `bin/afk.sh` start with no hand-run command; the "Updates Available" banner stops recurring.
- Pre-#153 provisions have no state file, and a missing state file is **never** fresh — their first launch takes one forced rebuild (the honest refresh this ADR exists for) and records state thereafter.
- The hash formula and its inputs are unchanged; recorded hashes keep matching what older provisions hashed. The state files are gitignored + dockerignored (machine-local build state, regenerated) and never enter the build context.
- One extra `pi --version` probe per launch (~sub-second); a stale-rebuild notice prints the drift via `pi_state_diff` (old state vs host now) so the forced rebuild is explainable, not mysterious.
- `pi update --extensions` on the host while a TUI container is running: the running container keeps its baked copy until its next launch (same inode semantics as every baked-then-refreshed artifact — mounts would be the alternative, but npm package trees are exactly what can't be file-copied, per the original bake rationale).
