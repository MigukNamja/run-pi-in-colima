# vito/cezar-launch

The host launcher decides how Cezar starts: bare inside a sandbox (`tui.sh`, `afk.sh`, unchanged), always in the built image on the macOS host. Nothing here changes `bin/afk.sh`, `bin/tui.sh`, `credential-proxy/` or the fork (#1068).

## What crosses the seam

- **Environment → mode**: platform plus a sandbox marker (`/.dockerenv` or `SANDCASTLE_SANDBOX=1`) → `bare` or `container`. A bare request on the host is refused with the launcher command.
- **Keychain → container**: the host reads Cezar's own item (service `cezar`, account `secrets-data-key:<uuid>` from `~/.cezar/secrets/.keychain-account`, the bare `secrets-data-key` when no marker exists) with `security find-generic-password -w`, requires a base64 32-byte key, writes it to a mode-0600 file in a 0700 temp dir, and bind-mounts that file read-only at the image's handoff path. The file is deleted once the container has started, and in a `finally`. Never env, argv or the image. Cezar creates the item on its first secret write; the launcher never does. A missing, unreadable, denied, empty or wrong-length item, or a marker that is not a UUID, refuses the launch (a malformed marker never falls back to the legacy account). macOS may prompt once for access to the item. Items under the old `vito-cezar` service are orphaned, not migrated. The marker sits in the rw-mounted `~/.cezar`, so the strict UUID check is what bounds a tampered marker; there is no file-backed fallback.
- **Proxy → container**: the container joins the run's per-run network from `withProxyCa` with its `env` (`HTTPS_PROXY`, CA variables) and the CA directory read-only.
- **Host → data**: `~/.cezar` is mounted as the one data volume; nothing wider.

## Interface

- `launch.sh [--mode bare|container]`: prints the decided mode; exit 0 decided, 1 refused.
- `cezarlaunch-shared.mjs`: `LAUNCHER_COMMAND`, `KEYCHAIN_SERVICE`, `KEYCHAIN_ACCOUNT`, `DATA_TARGET`, `CONTAINER_UID`, `CezarLaunchError`.
- `cezarlaunch-mode.mjs`: `detectSandbox`, `decideMode({platform, inSandbox, requested})`.
- `cezarlaunch-mounts.mjs`: `dataMounts({home, forbidden})` renders the single `-v` string and refuses an overlap with `~/.colima`, `~/Library/Keychains` or a caller-named root.
- `cezarlaunch-image.mjs`: `imageTag(sha)`, `requireImage({docker, sha})` refuses an absent image or a label other than the pinned sha; it never builds.
- `cezarlaunch-key.mjs`: `keychainAccount`, `keychainReader`, `resolveKey`, `withKeyFile`.
- `cezarlaunch-args.mjs`: `createArgs(...)` renders `docker create` (non-root, read-only root, no capabilities, network, proxy env, CA and data mounts, key-file mount).
- `cezarlaunch-launch.mjs`: `launch` and `launchContainer`; docker, the Keychain reader and `withProxyCa` are injected. Order: image check, key resolve, proxy up, create, start, drop key file, attach; the container, key file and proxy are removed on any exit.

## Invariants

- The mode rule is pinned in `test/cezarlaunch-mode.test.mjs`.
- The rendered `-v` list is exactly the CA and the data volume (`test/cezarlaunch-mounts.test.mjs`).
- No key value appears in any docker argv or env (`test/cezarlaunch-launch.test.mjs`).

## Error modes

- Host bare request, container request in a sandbox, unsupported host, unknown mode → `CezarLaunchError`, exit 1.
- Missing image, wrong label, unpinned sha, Keychain unavailable, item missing, empty or not 32 bytes, marker malformed → refused before the proxy starts.

## Index

- **Story**: MigukNamja/run-pi-in-colima#1068; image in `vito/cezar-image/`, mounts rule from #1066.
- **Tests**: `test/cezarlaunch-*.test.mjs`, offline only.
- **Not built**: a live start; reading the grants from the Cezar store and publishing a port for the cockpit (the per-run network is `--internal`) are follow-ups, so `launch.sh` decides the mode but does not yet start the container.
