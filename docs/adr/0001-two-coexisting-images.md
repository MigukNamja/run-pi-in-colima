# ADR-0001: Two coexisting images per scaffold (Option B)

**Status:** Accepted · 2026-10-17 · map #1, ticket #8 · amended 2026-10-18, issue #24 (single provisioning), issue #26 (TUI launcher build-if-needed)

## Context

Repos are used interactively by day (TUI) and AFK overnight (queue-churn). The AFK image must stay minimal (locked at charting), so one Dockerfile cannot serve both. Verified mechanics: sandcastle's `run()` never builds an image — `docker({ imageName })` is a stock option, the installer is the sole build point, and a missing image fails loudly.

## Decision

Both scaffolds live side-by-side in `.sandcastle/`:

- `Dockerfile` → interactive image, tag `sandcastle:<repo>` (stock `defaultImageName` naming)
- `Dockerfile.afk` → AFK image, tag `sandcastle:<repo>-afk`, referenced from AFK `main.mts` via `docker({ imageName: "sandcastle:<repo>-afk" })`

The installer builds both images (each from its own Dockerfile, its own tag) unless `--skip-build`.

## Consequences

- Both images stay warm; toggling between modes never re-provisions or rebuilds.
- Cost: one extra file, one `imageName` line in AFK `main.mts`, `-f` in the installer build — all verified stock options.
- Slice-ownership rules apply (spec §5, amended by #24): one installer owns both slices — the AFK slice from stock `init`, the interactive slice installer-authored.
- Deviation from stock's single-Dockerfile convention is contained in the installer, not in upstream.

## Amendment (2026-10-18, issue #24)

Provisioning is a single act: one `bin/init-repo.sh` run writes both slices (interactive + AFK) and both launchers, and builds both images (unless `--skip-build`). The two-coexisting-images decision stands unchanged — the minimal AFK image vs the full-QoL interactive image is a runtime necessity — but the interactive/AFK differentiation no longer exists at install time: the mode choice lives entirely with the launchers (`bin/tui.sh` vs `bin/afk.sh`). The original per-mode installer ownership (spec §5) collapses into one installer owning both slices, and the `--afk` install-mode flag is retired. With `--skip-build` a missing AFK image is a warning, not an abort: `bin/afk.sh` still build-if-needed on first launch (hash-gated), so a skipped AFK build self-heals at run time.

## Amendment (2026-10-18, issue #26)

The interactive image's tag — value unchanged, still the stock `defaultImageName` value — is now pinned by the installer into `tui.mts` (`docker({ imageName: "sandcastle:<repo>" })`) and parsed from there by `bin/tui.sh`, giving the interactive slice the same single-source-of-truth chain the AFK slice already had (`main.mts` → `bin/afk.sh`): the launcher cannot build a tag the runner won't use. "The installer is the sole build point" (Context) becomes "the installer and both launchers are the build points": `bin/tui.sh` is build-if-needed like `bin/afk.sh` — it builds the interactive image only when the pinned tag is missing or the installer's interactive hash (`.image-build-hash`: Dockerfile + models.json + advisor.json when present) is stale, writes the hash only after a verified build, and `--rebuild` forces one. A skipped interactive build therefore self-heals at first TUI launch, symmetric to the #24 AFK behavior.
