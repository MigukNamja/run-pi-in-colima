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
- `cezarlaunch-image.mjs`: `imageTag(sha)`, `requireImage({docker, sha})` refuses an absent image or a label other than the pinned sha; it never builds. `cezarlaunch-guard.mjs` carries the start guards: `acquireStartLock` (a `start.lock` directory under the native `~/.cache/run-pi-in-colima`, pid recorded; a holder whose pid is gone is taken over), `sweepWorkDirs` (removes `.seed-*`/`.take-*` left under `~/cezar-work/<repo>` by a hard kill), `requireCleanFork`, `imageLabel`, `ensureImage` (builds the cockpit image when it is absent or behind the fork sha and prints the old and new sha) and `ensureProxyImage` (builds `vito-proxy` with `PROXY_BUILD_ARGS` when absent).
- `cezarlaunch-export.mjs`: `snapshotSecrets`, `exportArgs`, `runExport`, `EXPORT_SCRIPT`.
- `cezarlaunch-args.mjs`: `createArgs(...)` renders `docker create` (non-root, read-only root, no capabilities, network, proxy env, `CEZ_HOME`, `CEZ_SECRETS_EXPORT`, CA and data mounts, and the one published port `-p 127.0.0.1:4321:4321`; no key mount).
- `cezarlaunch-clone.mjs`: `cloneDir`, `seedArgs`, `ensureClone` give the agent its own clone at `~/cezar-work/<repo>/clone`. The Mac runs git only in the user's repo (`stash create`, a temporary `refs/vito/wip`, `bundle create`); the clone is written by a no-network container from the bundle, so the Mac never runs git inside it. Carried over: local branches, tags, the checked-out branch, tracked uncommitted changes as branch `vito/wip`. Not carried: untracked and ignored files, stashes, remotes, hooks, git config. An existing clone is left untouched.
- `cezarlaunch-take.mjs`: `bundleArgs`, `fetchArgs`, `takeCommits` bring the agent's commits out. A no-network container (clone mounted read-only) writes `take.bundle`; the Mac runs `bundle verify` and a `fetch.fsckObjects` fetch into the user's own repo under `refs/vito/agent/{heads,tags}/*`, never inside the clone. A bundle carries no hooks or config.
- `cezarlaunch-takecli.mjs`: `launch.sh take <repo> --sha <image sha>` runs `takeCommits` with the real docker and git, prints the `refs/vito/agent/*` refs fetched and the inspect/merge commands; refused (exit 1) when `~/cezar-work/<repo>/clone` does not exist.
- `cezarlaunch-setup.mjs`: `setupArgs`, `runRepoSetup` run `vito/cezar/install.sh` (the repo-setup half) in a one-shot container from the image, as uid 10001 with `umask 022` and a trailing `chmod go+rX`, on the run's `--internal` proxy network with the npm route env (`handle.npmRoute.env`; refused without it, so `npm ci` can only reach the registry through the proxy). It mounts the clone rw and only `vito/cezar`, `bin/lib` and `afksync-base.mjs` read-only, never the repo root. It is idempotent through install.sh's lockfile stamp. `vito start` supports only clones of this repo: install.sh exits 2 before writing anything when the clone lacks `vito/cezar/cezar-gate.sh` or `.github/scripts/verify-local.sh`.
- `cezarlaunch-start.mjs`, `cezarlaunch-startcli.mjs`: `launch.sh start <repo> [--sha <fork-sha>] [--proxy-options <file>] [--grant <secret>]...` (env `VITO_CEZAR_SHA`, `VITO_PROXY_OPTIONS`, `VITO_GRANTS`) needs no flag: it takes the start lock, sweeps stale work dirs, refuses a dirty fork tree, builds the cockpit image when it is missing or behind the fork sha (printing both shas), builds `vito-proxy` when the default proxy options are used, then runs `ensureClone` and `launchContainer` and releases the lock on any exit. Refused inside a sandbox.
- `cezarlaunch-inputs.mjs`: where each input comes from. Sha: `git rev-parse refs/heads/vito` in the fork tree (`VITO_CEZAR_TREE`, else `.scratch/cezar`). Proxy options: image `vito-proxy` (refused with its `docker build` line when absent), command `node src/vitoproxy/vitoproxy-main.mjs`, log dir `~/.cache/run-pi-in-colima/proxy-logs/<runId>`. Grants: bindings (hosts, header, scheme) from the plain `~/.cezar/secrets/workspace.json`; the value from the host's `node <fork>/packages/cezar/dist/index.js secrets resolve --allow-file-key --workspace <NAME>...`: bindings come from the workspace store, so resolution is workspace-scoped; the CLI refuses a data key that is only a private file unless the caller opts in, and this host caller does because it is the component that hands the grant to the sidecar; values print only to a pipe and the names are the only argv. The sole proxy secret is granted by default, several need `--grant`. Resolution runs after the image check and export, inside `launchContainer`, and the values reach the sidecar only by `docker exec -i` stdin. `--sha` and `--proxy-options` override.
- `cezarlaunch-launch.mjs`: `launch` and `launchContainer`; docker (called as `docker(args, {input})`) and `withProxyCa` are injected. Order: image check, export one-shot, proxy up, repo setup (when `cloneDir` is given), create, start, attach; the container and proxy are removed on any exit.

## Invariants

- The mode rule is pinned in `test/cezarlaunch-mode.test.mjs`.
- The rendered `-v` list is exactly the CA and the data volume (`test/cezarlaunch-mounts.test.mjs`).
- The cockpit's create args carry no key, handoff, `secrets/` mount or secret-named env except `CEZ_SECRETS_EXPORT`; the export runs on every launch before the proxy and the cockpit (`test/cezarlaunch-launch.test.mjs`).
- The start guards are pinned in `test/cezarlaunch-guard.test.mjs`: a live lock holder refuses a second start, a dead holder is taken over, only `.seed-*`/`.take-*` are swept, a dirty fork is refused before docker is touched, and a missing or stale image is built with the old and new sha printed.

## Error modes

- Host bare request, container request in a sandbox, unsupported host, unknown mode → `CezarLaunchError`, exit 1.
- Missing image, wrong label, unpinned sha, an unreadable secrets store or a failed export → refused before the proxy starts.
- A second concurrent start → refused naming the holder pid; a dirty fork tree → refused before any image work; a build that fails or leaves the wrong sha label → refused, and the lock is released on every exit path.

## Index

- **Story**: MigukNamja/run-pi-in-colima#1068; image in `vito/cezar-image/`, mounts rule from #1066.
- **Tests**: `test/cezarlaunch-*.test.mjs`, offline only.
- **Not built**: a live start (the published port is pinned offline only). The grant must include a GitHub-bound secret for the npm route (`wantsNpmRoute`), else repo setup refuses.
