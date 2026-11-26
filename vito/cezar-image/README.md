# vito/cezar-image

The Cezar image is the one way Cezar (the cezar-fork, branch `vito`) runs on the Mac host: always from a built Docker image, never bare. Everything that builds it lives here so the fork stays untouched. Nothing here changes `credential-proxy/`, `bin/afk.sh`, `bin/tui.sh` or the fork (#1067).

## What crosses the seam

- **Fork → build**: a full 40-hex commit sha on `vito` and a clean checkout whose HEAD is that sha. The build exports exactly that commit with `git archive` into a temp context, so no `.git`, no untracked file and no working-tree edit can enter a layer.
- **Build → image**: both stages are `node:22-bookworm` (glibc; Alpine was dropped because repowise's native wheels and the glibc-only gitleaks/gh packages are proven on Debian, not musl). The fork's own `npm run build` runs in the build stage; the runtime stage adds `bash`, `git`, `jq`, `gh` (the official apt repo), `pi` (`npm install -g`, version-pinned) and, through `vito/cezar/image-install.sh`, `gitleaks` and `repowise`; it holds the built tree under `/opt/cezar`, a non-root user (`cezar`, uid 10001) and the entry. The image is labelled `runpi.cezar-image.sha=<sha>` and tagged `vito-cezar:<sha12>`, plus `runpi.cezar-image.sources=<digest>` over the Dockerfile and the three `/opt/entry` modules: the sha alone cannot tell a rebuilt entry from a stale one, so the launcher refuses an image whose sources label is not this tree's digest. Without that, a launcher can publish to a forwarder that listens on the wrong address and never say so.
- **Launcher → container**: no key. The cockpit gets `CEZ_SECRETS_EXPORT` (a path) and a state mount at `/state`; the launcher is #1068/#1090.

## Interface

- `build.sh <sha> <cezar-fork-tree> [tag]`: runs `src/cezarimage/cezarimage-cli.mjs`; exit 0 built, 1 refused, 2 usage.
- `cezarimage-sources.mjs`: `SOURCE_FILES` (the Dockerfile and the three `/opt/entry` modules) and `sourcesDigest({root, read})`, a stable 16-hex digest of them; builder and launcher both compute it from their own tree.
- `cezarimage-shared.mjs`: the vocabulary (`IMAGE_NAME`, `SHA_LABEL`, `SOURCES_LABEL`, `COCKPIT_ENTRY`, `KEY_ENV_PATTERN`, `CezarImageError`).
- `cezarimage-plan.mjs`: `requirePinnedSha(sha)`, `requireCleanTree({head, porcelain, sha})`, `buildArgs({sha, contextDir, tag, pins, sources})` returns the `docker build` argv (build args, both labels, tag).
- `cezarimage-build.mjs`: `prepareContext` and `buildImage({tree, sha, tag, docker, git, run})`; docker, git and the archive step are injected, and the context is removed in a `finally`.
- `cezarimage-entry.mjs`: `checkEnv` and `startCockpit`, the container entrypoint: it refuses an env var named like a key, token, secret or password (except `CEZ_SECRETS_EXPORT`, a path) and `CEZ_HANDOFF_FILE`, refuses to start without `CEZ_SECRETS_EXPORT`, then starts `cezar serve` with the env unchanged.
- `cezarimage-forward.mjs`: `startForwarder`, a pure TCP pipe, plus `parseForwardArgs` (`--listen <address> --target <host:port>`, refused when missing or malformed), and `forwardAddress` (the IPv4 on `eth0`, refused when absent). It runs twice in one launch. Beside the cockpit it is the entry's own hop from `eth0:4321` to `127.0.0.1:4321`, needed because the cockpit binds loopback only: the publish container connects to the cockpit's network address, where nothing would listen without this hop. And as the publish container's entry, `--entrypoint node /opt/entry/cezarimage-forward.mjs --listen 0.0.0.0 --target <cockpit-name>:4321` runs it with the image's own node under `--init`, so SIGTERM reaches node instead of waiting out `docker stop`. Host and every byte pass unchanged, so Cezar's own Host allowlist (kept on by the loopback bind) answers 403 to a rebinding Host such as `evil.com`; a no-Origin write with a loopback Host is accepted.
- `cezarimage-pins.mjs`: `readPins({repoRoot, run})` reads the pi package, gitleaks version and digests, and repowise version from the repo's own pin files (`bin/lib/gitleakspin.sh`, `repowisepin.sh`, `pimirror.sh`); `requirePins` refuses an empty pin or a `PI_CLI_PKG` without `@<version>`. They reach docker as `--build-arg`s, and the Dockerfile carries no literal.
- `Dockerfile`: two stages, copying only the pinned checkout, the entry sources and `image/` (`vito/cezar/image-install.sh` + `vito/cezar/lib/tools.sh`, the image-build half of the old `install.sh`); the build is not run offline. `vito/cezar/install.sh` is now the repo-setup half only (workflow, libraries, `--check`) and the one T9 runs.

## Invariants

- The publish container's forwarder listens on `0.0.0.0` inside a container that holds only the published port and the run network, never rewrites Host, and targets the cockpit by container name over Docker's embedded DNS rather than a frozen IP; the cockpit's own hop listens on its `eth0` address only, never `0.0.0.0`. The per-run network is the perimeter: a container already attached to it can reach the forwarder, forge a loopback Host and be trusted, and binding the published port to the Mac's loopback does not change that. Joining a network needs Docker daemon access, which an agent in this design does not have (no socket), so Docker-daemon-level access sits outside the threat model rather than being defended against. Who can attach: only a holder of the Docker daemon (the human on the Mac, or a process given the socket); the launcher creates the network per run and starts no other container on it. Decision (#1102): membership is not narrowed or checked, because anyone able to attach can equally `docker exec` into the cockpit and read `/state`, so a check would defend nothing the daemon does not already hand over. `test/cezarimage/cezarimage-forward.test.mjs` pins the behaviour (a write from a foreign source address with a forged loopback Host, no Origin and no cookie is accepted, as the forwarder never inspects the peer); the live sibling-container run needs Docker and is a separate human step.
- No `COPY`, `ADD`, `ENV` or `ARG` names `~/.cezar`, a key, a token or a secret (pinned in `test/cezarimage/cezarimage-dockerfile.test.mjs`).
- The image runs as a non-root user.
- An unpinned sha, a dirty tree or a HEAD that is not the pinned sha never reaches `docker build`.
- The cockpit never holds a data key: it reads the host-written metadata export.

## Error modes

- Unpinned sha, dirty tree, HEAD mismatch or a failing git, archive or docker step → `CezarImageError`, exit 1, no image.
- Key-shaped env var, `CEZ_HANDOFF_FILE`, or a missing `CEZ_SECRETS_EXPORT` → the container exits 1 before the cockpit starts.

## Index

- **Story**: MigukNamja/run-pi-in-colima#1067; the launcher is #1068, and #1090 removed the data-key handoff.
- **Tests**: `test/cezarimage/cezarimage-*.test.mjs`.
- **Not built**: a live image build is a separate human step; the image must be rebuilt for the new entry.
