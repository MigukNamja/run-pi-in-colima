# vito/cezar-image

The Cezar image is the one way Cezar (the cezar-fork, branch `vito`) runs on the Mac host: always from a built Docker image, never bare. Everything that builds it lives here so the fork stays untouched. Nothing here changes `credential-proxy/`, `bin/afk.sh`, `bin/tui.sh` or the fork (#1067).

## What crosses the seam

- **Fork → build**: a full 40-hex commit sha on `vito` and a clean checkout whose HEAD is that sha. The build exports exactly that commit with `git archive` into a temp context, so no `.git`, no untracked file and no working-tree edit can enter a layer.
- **Build → image**: both stages are `node:22-bookworm` (glibc; Alpine was dropped because repowise's native wheels and the glibc-only gitleaks/gh packages are proven on Debian, not musl). The fork's own `npm run build` runs in the build stage; the runtime stage installs what `vito/cezar/lib/tools.list` inventories — the apt layer (`bash git jq curl ca-certificates gnupg gcc libc6-dev python3 python3-dev python3-venv`, plus `gh` from the official apt repo), `pi` (`npm install -g`, version-pinned), and, through `vito/cezar/image-install.sh`, the manifest's release rows (rg 15.2.0, fd 10.5.0, per-arch sha256 committed in the manifest, installed by `vito/cezar/lib/release.sh`) and custom rows (gitleaks, repowise); a fail-fast census then verifies every row (`tool_has` version echo, dpkg status for apt packages). `ENV PI_OFFLINE=1` stops pi fetching rg/fd at runtime unpinned. It holds the built tree under `/opt/cezar`, a non-root user (`cezar`, uid 10001) and the entry. The image is labelled `runpi.cezar-image.sha=<sha>` and tagged `vito-cezar:<sha12>`.
- **Launcher → container**: no key. The cockpit gets `CEZ_SECRETS_EXPORT` (a path) and a state mount at `/state`; the launcher is #1068/#1090.

## Interface

- `build.sh <sha> <cezar-fork-tree> [tag]`: runs `src/cezarimage/cezarimage-cli.mjs`; exit 0 built, 1 refused, 2 usage.
- `cezarimage-shared.mjs`: the vocabulary (`IMAGE_NAME`, `SHA_LABEL`, `COCKPIT_ENTRY`, `KEY_ENV_PATTERN`, `CezarImageError`).
- `cezarimage-plan.mjs`: `requirePinnedSha(sha)`, `requireCleanTree({head, porcelain, sha})`, `buildArgs({sha, contextDir, tag})` returns the `docker build` argv (build arg, label, tag).
- `cezarimage-build.mjs`: `prepareContext` and `buildImage({tree, sha, tag, docker, git, run})`; docker, git and the archive step are injected, and the context is removed in a `finally`.
- `cezarimage-entry.mjs`: `checkEnv` and `startCockpit`, the container entrypoint: it refuses an env var named like a key, token, secret or password (except `CEZ_SECRETS_EXPORT`, a path) and `CEZ_HANDOFF_FILE`, refuses to start without `CEZ_SECRETS_EXPORT`, then starts `cezar serve` with the env unchanged.
- `cezarimage-forward.mjs`: `forwardAddress` (the IPv4 on `eth0`, refused when absent) and `startForwarder`, a pure TCP pipe from `eth0:4321` to `127.0.0.1:4321`. Host and every byte pass unchanged, so Cezar's own Host allowlist (kept on by the loopback bind) answers 403 to a rebinding Host such as `evil.com`; a no-Origin write with a loopback Host is accepted. The entry starts it beside the cockpit and exits 1 if it cannot listen.
- `cezarimage-pins.mjs`: `readPins({repoRoot, run})` reads the pi package, gitleaks version and digests, and repowise version from the repo's own pin files (`bin/lib/gitleakspin.sh`, `repowisepin.sh`, `pimirror.sh`); `requirePins` refuses an empty pin or a `PI_CLI_PKG` without `@<version>`. `readTools({repoRoot})` reads and validates the tool manifest (`vito/cezar/lib/tools.list`): exact versions and both arch digests for release rows, env-var names for custom/external rows, package names for apt rows. The pins reach docker as `--build-arg`s; the manifest itself rides the copied `image/` directory — new tools add no build args, and the Dockerfile carries no literal.
- `vito/cezar/lib/tools.list`: the tool inventory of the image — one pipe-separated row per tool on PATH (`name|kind|version|tag|repo|asset|binpath|sha_x64|sha_arm64|check`). Kinds: `release` (GitHub release tarball, installed by `lib/release.sh`), `custom` (installed by `install_<name>` in `lib/tools.sh`; pins stay in `bin/lib/`), `apt` (Debian package, Debian-trust, unpinned), `external` (installed by the Dockerfile outside `image-install.sh`). Adding a tool is one row; the census, the validator, the host checks and the table-driven tests all follow from it.
- `Dockerfile`: two stages, copying only the pinned checkout, the entry sources and `image/` (`vito/cezar/image-install.sh` + `vito/cezar/lib/tools.sh`, the image-build half of the old `install.sh`); the build is not run offline. `vito/cezar/install.sh` is now the repo-setup half only (workflow, libraries, `--check`) and the one T9 runs.

## Invariants

- The forwarder listens on the `eth0` address only, never `0.0.0.0`, and never rewrites Host. Nothing besides the cockpit, the forwarder and the proxy sidecar may join the per-run network: a sibling that forges a loopback Host would be trusted, so the network is the perimeter.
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
