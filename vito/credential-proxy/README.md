# vito/credential-proxy

The Vito credential proxy is one proxy per run: it injects each secret into requests to the hosts that secret is bound to, and logs every request. It belongs to Vito (the Cezar fork), a separate implementation from `afk.sh` and `tui.sh`; nothing here changes `credential-proxy/` or reads `~/.sandcastle-secrets`. This folder holds the policy, the handoff, the log record and the lifecycle (#1062); the per-run CA is generated host-side (#1064); the in-container proxy server is not built yet.

## What crosses the seam

- **Cezar store → host**: secrets and their bindings (hosts, header, scheme, optional placeholder env var) live in Cezar's store under `~/.cezar/secrets/`, with the data key in the macOS Keychain. The host resolves them with `cezar secrets resolve`, which refuses a terminal; Vito never passes `--allow-file-key`, and a run refuses to start without a Keychain data key.
- **Host → proxy**: values reach the proxy by stdin or a mode-0600 tmpfs file deleted after load. Never by container env var or argv, which `docker inspect` and `/proc` expose.
- **Sandbox → proxy**: the sandbox sees only the proxy alias and placeholder values; the proxy terminates TLS with a per-run CA mounted read-only.
- **Proxy → upstream**: only a request whose host matches a granted secret's binding receives that secret.

## Interface

- `vitoproxy-shared.mjs`: the vocabulary (`NETWORK_ALIAS`, `PROXY_PORT`, the two docker labels, handoff channels, `VitoProxyError`).
- `vitoproxy-policy.mjs`: `parseGrants(list)` validates grants (exact hosts, no wildcard); `decide(grants, request, unbound)` returns `inject`, `refuse` or `pass`. A bound host must present the grant's header and scheme, else it is refused; an unbound host is refused unless the caller passes `"pass"` (`UNBOUND_DEFAULT` is `refuse`).
- `vitoproxy-handoff.mjs`: `loadHandoff({channel, stdinText, path})` reads grants from `stdin` or a mode-0600 file it deletes after load; `env` and `argv` are refused.
- `vitoproxy-egresslog.mjs`: `logRecord` builds one JSON line from host, port, method class, status, bytes and the secret's name, from a fixed field list, so a value or header cannot reach the log.
- `vitoproxy-lifecycle.mjs`: `startProxy`, `stopProxy`, `withProxy` (teardown in a `finally`), `reapStale` (age-gated), `sandboxEnv`, `sandboxNetwork`; docker is injected. The proxy runs on an `--internal` per-run network plus the default bridge for upstream, takes the handoff by `docker exec -i` into a 0700 tmpfs, mounts the CA read-only and a log directory the sandbox is never given.

- `vitoproxy-ca.mjs`: `generateRunCa({runId, grants, baseDir, forbiddenRoots, openssl})` makes a fresh name-constrained CA in a 0700 `mkdtemp` directory outside `forbiddenRoots` and returns `proxyDir` (key and cert, mounted as the proxy's `caDir`) and `sandboxDir` (the public cert only); `removeRunCa` and `withRunCa` tear it down; `openssl` is injected.

## Mount inspection

The sandbox mount table (`test/fixtures/sandbox-mounts.txt`, from `mount | grep virtiofs` in an interactive sandbox) lists the workspace, the repo `.git`, and read-only config files: `~/.cezar`, `~/.colima` and the Keychain are absent. The cezar-fork checkout at `.scratch/cezar` is inside the workspace mount, so an interactive sandbox does see it; a Vito sandbox must not bind the workspace that way (Vito sandbox story). The proxy's own bind mounts are pinned to the CA and the log directory.

## Invariants

- The Vito proxy vocabulary never collides with the AFK and TUI one (`llmproxy`, `runpi.credproxy`, `rpi-proxy-*`).
- No source here names `~/.sandcastle-secrets` or accepts a file-backed data key.
- A secret value never appears in env, argv, an image layer or the log.
- One proxy per run; a read-only versus read-write split is a choice of granted secrets.

## Error modes

- Keychain unavailable → the run refuses before any sandbox exists (`VitoProxyError`).
- A granted secret with no binding, or a request to a bound host with the wrong header or scheme → refused.

## Index

- **Story**: MigukNamja/run-pi-in-colima#1062; the settings page that writes the records is MigukNamja/cezar-fork#2.
- **Tests**: `test/vitoproxy-*.test.mjs`.
- **Not built**: the proxy server inside the image (CONNECT, TLS termination, the log writer); a live probe is a separate human step.
