# vito/cezar-image

The Cezar image is the one way Cezar (the cezar-fork, branch `vito`) runs on the Mac host: always from a built Docker image, never bare. Everything that builds it lives here so the fork stays untouched. Nothing here changes `credential-proxy/`, `bin/afk.sh`, `bin/tui.sh` or the fork (#1067).

## What crosses the seam

- **Fork → build**: a full 40-hex commit sha on `vito` and a clean checkout whose HEAD is that sha. The build exports exactly that commit with `git archive` into a temp context, so no `.git`, no untracked file and no working-tree edit can enter a layer.
- **Build → image**: the fork's own `npm run build` runs in a build stage; the runtime stage holds the built tree under `/opt/cezar`, a non-root user (`cezar`, uid 10001) and the entry. The image is labelled `runpi.cezar-image.sha=<sha>` and tagged `vito-cezar:<sha12>`.
- **Launcher → container**: the data key arrives only as a mode-0600 file at `/run/vito-handoff/data-key` that the launcher mounts at run time. Never env, argv or a file in the image. The launcher is #1068.

## Interface

- `build.sh <sha> <cezar-fork-tree> [tag]`: runs `src/cezarimage-cli.mjs`; exit 0 built, 1 refused, 2 usage.
- `cezarimage-shared.mjs`: the vocabulary (`IMAGE_NAME`, `SHA_LABEL`, `HANDOFF_PATH`, `COCKPIT_ENTRY`, `KEY_ENV_PATTERN`, `CezarImageError`).
- `cezarimage-plan.mjs`: `requirePinnedSha(sha)`, `requireCleanTree({head, porcelain, sha})`, `buildArgs({sha, contextDir, tag})` returns the `docker build` argv (build arg, label, tag).
- `cezarimage-build.mjs`: `prepareContext` and `buildImage({tree, sha, tag, docker, git, run})`; docker, git and the archive step are injected, and the context is removed in a `finally`.
- `cezarimage-entry.mjs`: `checkHandoff` and `startCockpit`, the container entrypoint: it refuses an env var named like a key, token, secret or password, then a missing, loose or empty handoff, then starts `cezar serve`.
- `Dockerfile`: two stages, copying only the pinned checkout and the two entry sources; the build is not run offline.

## Invariants

- No `COPY`, `ADD`, `ENV` or `ARG` names `~/.cezar`, a key, a token or a secret (pinned in `test/cezarimage-dockerfile.test.mjs`).
- The image runs as a non-root user.
- An unpinned sha, a dirty tree or a HEAD that is not the pinned sha never reaches `docker build`.
- The data key is read only from the launcher's handoff.

## Error modes

- Unpinned sha, dirty tree, HEAD mismatch or a failing git, archive or docker step → `CezarImageError`, exit 1, no image.
- Key-shaped env var, or an absent, group/world-readable or empty handoff → the container exits 1 before the cockpit starts.

## Index

- **Story**: MigukNamja/run-pi-in-colima#1067; the launcher that provides the handoff is #1068.
- **Tests**: `test/cezarimage-*.test.mjs`.
- **Not built**: a live image build is a separate human step; how the fork's cockpit consumes the handoff file is settled with the launcher (#1068).
