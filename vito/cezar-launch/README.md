# vito/cezar-launch

The host launcher decides how Cezar starts: bare inside a sandbox (`tui.sh`, `afk.sh`, unchanged), always in the built image on the macOS host. Nothing here changes `bin/afk.sh`, `bin/tui.sh`, `credential-proxy/` or the fork (#1068).

## What crosses the seam

- **Environment → mode**: platform plus a sandbox marker (`/.dockerenv` or `SANDCASTLE_SANDBOX=1`) → `bare` or `container`. A bare request on the host is refused with the launcher command.
- **Secrets store → export → cockpit**: the cockpit gets no key, no handoff dir and no `secrets/` mount. Before every cockpit start the launcher reads the plain `*.json` files of `~/.cezar/secrets/` (names, audiences, bindings, ciphertext; never the Keychain or a key), pipes them as JSON on stdin to a one-shot container from the same image (`--network none`, read-only root, no env, only `~/.cezar/cockpit` mounted) which writes them to a tmpfs and runs `cezar secrets export --out /state/secrets-export.json` key-absent. A failed export, or an unreadable store, refuses the launch rather than starting on a stale file. The cockpit then runs with `CEZ_SECRETS_EXPORT` set and `CEZ_HOME=/state`, so the Secrets page lists names, hosts and headers and `PUT`/`DELETE` answer 403.
- **Proxy → container**: the container joins the run's per-run network from `withProxyCa` with its `env` (`HTTPS_PROXY`, CA variables) and the CA directory read-only.
- **Host → data**: only `~/.cezar/cockpit` is mounted (rw, at `/state`); `~/.cezar/secrets` is never a mount and the dataMounts rule refuses an overlap with it.

## Interface

- `launch.sh [--mode bare|container]`: prints the decided mode; exit 0 decided, 1 refused.
- `cezarlaunch-shared.mjs`: `LAUNCHER_COMMAND`, `KEYCHAIN_SERVICE`, `KEYCHAIN_ACCOUNT`, `DATA_TARGET`, `CONTAINER_UID`, `CezarLaunchError`.
- `cezarlaunch-mode.mjs`: `detectSandbox`, `decideMode({platform, inSandbox, requested})`.
- `cezarlaunch-mounts.mjs`: `dataMounts({home, forbidden})` renders the single `-v` string and refuses an overlap with `~/.colima`, `~/Library/Keychains` or a caller-named root.
- `cezarlaunch-image.mjs`: `imageTag(sha)`, `requireImage({docker, sha})` refuses an absent image or a label other than the pinned sha; it never builds.
- `cezarlaunch-export.mjs`: `snapshotSecrets`, `exportArgs`, `runExport`, `EXPORT_SCRIPT`.
- `cezarlaunch-args.mjs`: `createArgs(...)` renders `docker create` (non-root, read-only root, no capabilities, network, proxy env, `CEZ_HOME`, `CEZ_SECRETS_EXPORT`, CA and data mounts; no key mount).
- `cezarlaunch-clone.mjs`: `cloneDir`, `seedArgs`, `ensureClone` give the agent its own clone at `~/cezar-work/<repo>/clone`. The Mac runs git only in the user's repo (`stash create`, a temporary `refs/vito/wip`, `bundle create`); the clone is written by a no-network container from the bundle, so the Mac never runs git inside it. Carried over: local branches, tags, the checked-out branch, tracked uncommitted changes as branch `vito/wip`. Not carried: untracked and ignored files, stashes, remotes, hooks, git config. An existing clone is left untouched.
- `cezarlaunch-take.mjs`: `bundleArgs`, `fetchArgs`, `takeCommits` bring the agent's commits out. A no-network container (clone mounted read-only) writes `take.bundle`; the Mac runs `bundle verify` and a `fetch.fsckObjects` fetch into the user's own repo under `refs/vito/agent/{heads,tags}/*`, never inside the clone. A bundle carries no hooks or config.
- `cezarlaunch-takecli.mjs`: `launch.sh take <repo> --sha <image sha>` runs `takeCommits` with the real docker and git, prints the `refs/vito/agent/*` refs fetched and the inspect/merge commands; refused (exit 1) when `~/cezar-work/<repo>/clone` does not exist.
- `cezarlaunch-setup.mjs`: `setupArgs`, `runRepoSetup` run `vito/cezar/install.sh` (the repo-setup half) in a one-shot container from the image, as uid 10001 with `umask 022` and a trailing `chmod go+rX`, on the run's `--internal` proxy network with the npm route env (`handle.npmRoute.env`; refused without it, so `npm ci` can only reach the registry through the proxy). It mounts the clone rw and only `vito/cezar`, `bin/lib` and `afksync-base.mjs` read-only, never the repo root. It is idempotent through install.sh's lockfile stamp. `vito start` supports only clones of this repo: install.sh exits 2 before writing anything when the clone lacks `vito/cezar/cezar-gate.sh` or `.github/scripts/verify-local.sh`.
- `cezarlaunch-start.mjs`, `cezarlaunch-startcli.mjs`: `launch.sh start <repo> [--sha <fork-sha>] [--proxy-options <file>]` (env `VITO_CEZAR_SHA`, `VITO_PROXY_OPTIONS`) checks the image, runs `ensureClone`, then `launchContainer` with `cloneDir` and `vitoRoot`. The proxy-options JSON carries `image`, `command`, `logDir` and raw `grants`; sourcing grants from the store is not built. Refused inside a sandbox.
- `cezarlaunch-launch.mjs`: `launch` and `launchContainer`; docker (called as `docker(args, {input})`) and `withProxyCa` are injected. Order: image check, export one-shot, proxy up, repo setup (when `cloneDir` is given), create, start, attach; the container and proxy are removed on any exit.

## Invariants

- The mode rule is pinned in `test/cezarlaunch-mode.test.mjs`.
- The rendered `-v` list is exactly the CA and the data volume (`test/cezarlaunch-mounts.test.mjs`).
- The cockpit's create args carry no key, handoff, `secrets/` mount or secret-named env except `CEZ_SECRETS_EXPORT`; the export runs on every launch before the proxy and the cockpit (`test/cezarlaunch-launch.test.mjs`).

## Error modes

- Host bare request, container request in a sandbox, unsupported host, unknown mode → `CezarLaunchError`, exit 1.
- Missing image, wrong label, unpinned sha, an unreadable secrets store or a failed export → refused before the proxy starts.

## Index

- **Story**: MigukNamja/run-pi-in-colima#1068; image in `vito/cezar-image/`, mounts rule from #1066.
- **Tests**: `test/cezarlaunch-*.test.mjs`, offline only.
- **Not built**: a live start; the proxy grants (the decrypted provider credential reaching only the sidecar) are unresolved: nothing yet decrypts the store on the host, tracked on #1090; and publishing the cockpit port.
