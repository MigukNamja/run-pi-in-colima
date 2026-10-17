# ADR-0001: Two coexisting images per scaffold (Option B)

**Status:** Accepted · 2026-10-17 · map #1, ticket #8

## Context

Repos are used interactively by day (TUI) and AFK overnight (queue-churn). The AFK image must stay minimal (locked at charting), so one Dockerfile cannot serve both. Verified mechanics: sandcastle's `run()` never builds an image — `docker({ imageName })` is a stock option, the installer is the sole build point, and a missing image fails loudly.

## Decision

Both scaffolds live side-by-side in `.sandcastle/`:

- `Dockerfile` → interactive image, tag `sandcastle:<repo>` (stock `defaultImageName` naming)
- `Dockerfile.afk` → AFK image, tag `sandcastle:<repo>-afk`, referenced from AFK `main.mts` via `docker({ imageName: "sandcastle:<repo>-afk" })`

The installer builds the mode's image with `-f` unless `--skip-build`.

## Consequences

- Both images stay warm; toggling between modes never re-provisions or rebuilds.
- Cost: one extra file, one `imageName` line in AFK `main.mts`, `-f` in the installer build — all verified stock options.
- Mode-file ownership rules apply (spec §5): each installer is idempotent for its own files and never deletes the other mode's files.
- Deviation from stock's single-Dockerfile convention is contained in the installer, not in upstream.
