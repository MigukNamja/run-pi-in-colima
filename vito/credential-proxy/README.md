# vito/credential-proxy

The Vito credential proxy is one proxy per run: it injects each secret into requests to the hosts that secret is bound to, and logs every request. It belongs to Vito (the Cezar fork), a separate implementation from `afk.sh` and `tui.sh`; nothing here changes `credential-proxy/` or reads `~/.sandcastle-secrets`. This folder is a skeleton (#1062): the vocabulary and the contract exist, the lifecycle does not yet.

## What crosses the seam

- **Cezar store → host**: secrets and their bindings (hosts, header, scheme, optional placeholder env var) live in Cezar's store under `~/.cezar/secrets/`, with the data key in the macOS Keychain. The host resolves them with `cezar secrets resolve`, which refuses a terminal; Vito never passes `--allow-file-key`, and a run refuses to start without a Keychain data key.
- **Host → proxy**: values reach the proxy by stdin or a mode-0600 tmpfs file deleted after load. Never by container env var or argv, which `docker inspect` and `/proc` expose.
- **Sandbox → proxy**: the sandbox sees only the proxy alias and placeholder values; the proxy terminates TLS with a per-run CA mounted read-only.
- **Proxy → upstream**: only a request whose host matches a granted secret's binding receives that secret.

## Interface

Not yet built. `src/vitoproxy-shared.mjs` holds the vocabulary: `NETWORK_ALIAS`, `PROXY_PORT`, the two docker labels, `SECRET_SOURCE`, the accepted and refused handoff channels, `KEY_BACKEND_REQUIRED` and `VitoProxyError`. The lifecycle, config rendering and egress log arrive with the rest of #1062.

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
- **Tests**: `test/vitoproxy-shared.test.mjs`.
