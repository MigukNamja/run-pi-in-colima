# vito/cezar-image

The Cezar image is the one way Cezar (the cezar-fork, branch `vito`) runs on the Mac host: always from a built Docker image, never bare. Everything that builds it lives here so the fork stays untouched. Nothing here changes `credential-proxy/`, `bin/afk.sh`, `bin/tui.sh` or the fork (#1067).

## What crosses the seam

- **Fork → build**: a full 40-hex commit sha on `vito` and a clean checkout whose HEAD is that sha. The build exports exactly that commit with `git archive` into a temp context, so no `.git`, no untracked file and no working-tree edit can enter a layer.
- **Build → image**: both stages are `node:22-bookworm` (glibc; Alpine was dropped because repowise's native wheels and the glibc-only gitleaks/gh packages are proven on Debian, not musl). The fork's own `npm run build` runs in the build stage; the runtime stage adds `bash`, `git`, `jq`, `gh` (the official apt repo), `pi` (`npm install -g`, version-pinned) and, through `vito/cezar/image-install.sh`, `gitleaks` and `repowise`; it holds the built tree under `/opt/cezar`, a non-root user (`cezar`, uid 10001) and the entry. The image is labelled `runpi.cezar-image.sha=<sha>` and tagged `vito-cezar:<sha12>`.
- **Launcher → container**: the data key arrives only as a mode-0600 file at `/run/vito-handoff/data-key` that the launcher mounts at run time. Never env, argv or a file in the image. The launcher is #1068.

## Interface

- `build.sh <sha> <cezar-fork-tree> [tag]`: runs `src/cezarimage/cezarimage-cli.mjs`; exit 0 built, 1 refused, 2 usage.
- `cezarimage-shared.mjs`: the vocabulary (`IMAGE_NAME`, `SHA_LABEL`, `HANDOFF_PATH`, `COCKPIT_ENTRY`, `KEY_ENV_PATTERN`, `CezarImageError`).
- `cezarimage-plan.mjs`: `requirePinnedSha(sha)`, `requireCleanTree({head, porcelain, sha})`, `buildArgs({sha, contextDir, tag})` returns the `docker build` argv (build arg, label, tag).
- `cezarimage-build.mjs`: `prepareContext` and `buildImage({tree, sha, tag, docker, git, run})`; docker, git and the archive step are injected, and the context is removed in a `finally`.
- `cezarimage-entry.mjs`: `checkHandoff` and `startCockpit`, the container entrypoint: it refuses an env var named like a key, token, secret or password, then a missing, loose or empty handoff, then a handoff that is not a 32-byte base64 key, then starts `cezar serve` with `CEZ_HANDOFF_FILE` naming the handoff path (a path, never the key); the fork's cockpit reads it once into memory and drops the variable.
- `cezarimage-pins.mjs`: `readPins({repoRoot, run})` reads the pi package, gitleaks version and digests, and repowise version from the repo's own pin files (`bin/lib/gitleakspin.sh`, `repowisepin.sh`, `pimirror.sh`); `requirePins` refuses an empty pin or a `PI_CLI_PKG` without `@<version>`. They reach docker as `--build-arg`s, and the Dockerfile carries no literal.
- `Dockerfile`: two stages, copying only the pinned checkout, the entry sources and `image/` (`vito/cezar/image-install.sh` + `vito/cezar/lib/tools.sh`, the image-build half of the old `install.sh`); the build is not run offline. `vito/cezar/install.sh` is now the repo-setup half only (workflow, libraries, `--check`) and the one T9 runs.

## Invariants

- No `COPY`, `ADD`, `ENV` or `ARG` names `~/.cezar`, a key, a token or a secret (pinned in `test/cezarimage-dockerfile.test.mjs`).
- The image runs as a non-root user.
- An unpinned sha, a dirty tree or a HEAD that is not the pinned sha never reaches `docker build`.
- The data key is read only from the launcher's handoff.

## Error modes

- Unpinned sha, dirty tree, HEAD mismatch or a failing git, archive or docker step → `CezarImageError`, exit 1, no image.
- Key-shaped env var, or an absent, group/world-readable, empty or wrong-sized handoff → the container exits 1 before the cockpit starts.

## Index

- **Story**: MigukNamja/run-pi-in-colima#1067; the launcher that provides the handoff is #1068.
- **Tests**: `test/cezarimage-*.test.mjs`.
- **Not built**: a live image build is a separate human step. The fork side of the handoff is `CEZ_HANDOFF_FILE` (`packages/cezar/src/workspace/secret-handoff.ts`, branch `work/issue-4-handoff` of the cezar-fork); the file is a read-only mount owned by the container uid, so it stays readable to the cockpit's children until the container ends, and only the path is withheld from them (#1077).
