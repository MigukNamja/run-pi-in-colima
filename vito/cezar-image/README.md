# vito/cezar-image

The Cezar image is the one way Cezar (the cezar-fork, branch `vito`) runs on the Mac host: always from a built Docker image, never bare. Everything that builds it lives here so the fork stays untouched. Nothing here changes `credential-proxy/`, `bin/afk.sh`, `bin/tui.sh` or the fork (#1067).

## What crosses the seam

- **Fork → build**: a full 40-hex commit sha on `vito` and a clean checkout whose HEAD is that sha. The build exports exactly that commit with `git archive` into a temp context, so no `.git`, no untracked file and no working-tree edit can enter a layer.
- **Build → image**: the fork's own `npm run build` runs in a build stage; the runtime stage holds the built tree under `/opt/cezar`, a non-root user (`cezar`, uid 10001) and the entry. The image is labelled `runpi.cezar-image.sha=<sha>` and tagged `vito-cezar:<sha12>`.
- **Launcher → container**: no key. The cockpit gets `CEZ_SECRETS_EXPORT` (a path) and a state mount at `/state`; the launcher is #1068/#1090.

## Interface

- `build.sh <sha> <cezar-fork-tree> [tag]`: runs `src/cezarimage/cezarimage-cli.mjs`; exit 0 built, 1 refused, 2 usage.
- `cezarimage-shared.mjs`: the vocabulary (`IMAGE_NAME`, `SHA_LABEL`, `COCKPIT_ENTRY`, `KEY_ENV_PATTERN`, `CezarImageError`).
- `cezarimage-plan.mjs`: `requirePinnedSha(sha)`, `requireCleanTree({head, porcelain, sha})`, `buildArgs({sha, contextDir, tag})` returns the `docker build` argv (build arg, label, tag).
- `cezarimage-build.mjs`: `prepareContext` and `buildImage({tree, sha, tag, docker, git, run})`; docker, git and the archive step are injected, and the context is removed in a `finally`.
- `cezarimage-entry.mjs`: `checkEnv` and `startCockpit`, the container entrypoint: it refuses an env var named like a key, token, secret or password (except `CEZ_SECRETS_EXPORT`, a path) and `CEZ_HANDOFF_FILE`, refuses to start without `CEZ_SECRETS_EXPORT`, then starts `cezar serve` with the env unchanged.
- `Dockerfile`: two stages, copying only the pinned checkout and the two entry sources; the build is not run offline.

## Invariants

- No `COPY`, `ADD`, `ENV` or `ARG` names `~/.cezar`, a key, a token or a secret (pinned in `test/cezarimage-dockerfile.test.mjs`).
- The image runs as a non-root user.
- An unpinned sha, a dirty tree or a HEAD that is not the pinned sha never reaches `docker build`.
- The cockpit never holds a data key: it reads the host-written metadata export.

## Error modes

- Unpinned sha, dirty tree, HEAD mismatch or a failing git, archive or docker step → `CezarImageError`, exit 1, no image.
- Key-shaped env var, `CEZ_HANDOFF_FILE`, or a missing `CEZ_SECRETS_EXPORT` → the container exits 1 before the cockpit starts.

## Index

- **Story**: MigukNamja/run-pi-in-colima#1067; the launcher is #1068, and #1090 removed the data-key handoff.
- **Tests**: `test/cezarimage-*.test.mjs`.
- **Not built**: a live image build is a separate human step; the image must be rebuilt for the new entry.
