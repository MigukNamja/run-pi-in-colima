# vito/credential-proxy

The Vito credential proxy is one proxy per run: it injects each secret into requests to the hosts that secret is bound to, and logs every request. It belongs to Vito (the Cezar fork), a separate implementation from `afk.sh` and `tui.sh`; nothing here changes `credential-proxy/` or reads `~/.sandcastle-secrets`. This folder holds the policy, the handoff, the log record and the lifecycle (#1062); the in-container proxy server is #1063; the per-run CA is generated host-side (#1064).

## What crosses the seam

- **Cezar store → host**: secrets and their bindings (hosts, header, scheme, optional repo, optional placeholder env var) live in Cezar's store under `~/.cezar/secrets/`, with the data key in the macOS Keychain. The host resolves them with `cezar secrets resolve`, which refuses a terminal; Vito never passes `--allow-file-key`, and a run refuses to start without a Keychain data key.
- **Host → proxy**: values reach the proxy by stdin or a mode-0600 tmpfs file deleted after load. Never by container env var or argv, which `docker inspect` and `/proc` expose.
- **Sandbox → proxy**: the sandbox sees only the proxy alias and placeholder values; the proxy terminates TLS with a per-run CA mounted read-only.
- **Proxy → upstream**: only a request whose host matches a granted secret's binding receives that secret.

## Interface

- `vitoproxy-shared.mjs`: the vocabulary (`NETWORK_ALIAS`, `PROXY_PORT`, the two docker labels, handoff channels, `VitoProxyError`).
- `vitoproxy-policy.mjs`: `parseGrants(list)` validates grants (exact hosts, no wildcard); `decide(grants, request, unbound)` returns `inject`, `refuse` or `pass`. A bound host must present the grant's header and scheme, else it is refused; an unbound host is refused unless the caller passes `"pass"` (`UNBOUND_DEFAULT` is `refuse`).
- `vitoproxy-handoff.mjs`: `loadHandoff({channel, stdinText, path})` reads grants from `stdin` or a mode-0600 file it deletes after load; `env` and `argv` are refused.
- `vitoproxy-egresslog.mjs`: `logRecord` builds one JSON line from host, port, method class, status, bytes and the secret's name, from a fixed field list, so a value or header cannot reach the log.
- `vitoproxy-main.mjs`: the container entry. It waits for the handoff file the lifecycle writes after start, then `startServer` loads it (absent, malformed or wrong mode refuses, exit 1) and listens on `PROXY_PORT`.
- `vitoproxy-server.mjs` / `vitoproxy-forward.mjs`: `createProxy` serves proxy-style HTTP and `CONNECT`. A `CONNECT` to a bound host is terminated with a leaf certificate (`vitoproxy-leaf.mjs`, minted by `openssl` from `/ca/ca.crt` and `/ca/ca.key`) and each inner request goes through `decide`; an unbound `CONNECT` is refused or, under `pass`, tunnelled blind. A bound host over cleartext is refused (`cleartext-injection`), never injected. A refusal is a 403 JSON body naming the reason and host, never a value. Every request appends one `logRecord` line to `/var/log/vitoproxy/requests.log`.
- `vitoproxy-recvpack.mjs`: a `git-receive-pack` POST is held until its command pkt-lines are read (capped at 64 KiB, across chunk boundaries), then forwarded intact or refused. `POLICY` names per-repo protected refs; on `miguknamja/run-pi-in-colima` a delete of `refs/heads/main` is refused. An update of it with a non-zero old id is held whole (cap 64 MiB, over it refuses) and checked by `vitoproxy-packwalk.mjs`: `parsePack` reads the commit objects out of the pushed pack (plain, OFS and REF deltified; the id is the hash of the content) and `descends` walks parents from the new id; reaching the old id passes, and each parent outside the pack (at most 50) is asked of `vitoproxy-compare.mjs` (`GET api.github.com/repos/<repo>/compare/<old>...<parent>` with the request's injected credential, allowed only on `ahead` or `identical`; a non-200, bad body, error or 10 s timeout refuses). Not reaching the old id refuses as `force-push of <ref>`; an unreadable pack or a failed compare refuses as `ancestry check failed`. A create is not checked. The proxy never uploads anything to a hidden ref. A gzip body, a truncated or oversized head, or an empty command list followed by a pack is refused as a whole; a body of exactly `0000` (git's auth probe) passes. Repo names match case-insensitively without `.git`. When a `POLICY` rule protects a ref, an update of it with a non-zero old id is checked through `vitoproxy-compare.mjs`: `GET api.github.com/repos/<repo>/compare/<old>...<new>` with the request's injected credential, allowed only on status `ahead` or `identical`; a non-200, bad body, error or 10 s timeout refuses (`force-push of <ref>` or `compare failed`); a create is not compared.
- `vitoproxy-packwalk.mjs`: the pack reader and the descent walk named above.
- `image/Dockerfile`: node plus `openssl`, copying `src/` only; the build is not run offline.
- `vitoproxy-lifecycle.mjs` (`startProxy` takes `addHosts`, `host:ip` pins rendered as `--add-host` on the proxy container, for upstream names the Colima VM's DNS cannot resolve, #1331): `startProxy`, `stopProxy`, `withProxy` (teardown in a `finally`), `reapStale` (age-gated), `sandboxEnv`, `sandboxNetwork`; docker is injected. The proxy runs on an `--internal` per-run network plus the default bridge for upstream, takes the handoff by `docker exec -i` into a 0700 tmpfs, mounts the CA read-only and a log directory the sandbox is never given.

- `vitoproxy-ca.mjs`: `generateRunCa({runId, grants, baseDir, forbiddenRoots, openssl})` makes a fresh name-constrained CA in a 0700 `mkdtemp` directory outside `forbiddenRoots` and returns `proxyDir` (key and cert, mounted as the proxy's `caDir`) and `sandboxDir` (the public cert only); `removeRunCa` and `withRunCa` tear it down; `openssl` is injected. `baseDir` defaults to `~/.cache/run-pi-in-colima/proxy-tls` (or `VITO_RUN_DIR`), a path colima shares with the VM, never the macOS temp directory. The generated cert is checked for its name constraints, and a refusing `openssl` fails loudly. `notBefore` is not backdated (portable `openssl` has no flag for it; `-days 1` bounds the other side): a VM clock behind the Mac's can make the cert not yet valid for a few minutes, an accepted risk.
- `vitoproxy-run.mjs`: `withProxyCa(options, fn)` generates the CA, starts the proxy on `proxyDir`, hands `fn` the network, `env`, `sandboxMount` and `sandboxCaDir` (cert only), and removes the proxy and the CA on return, throw, SIGINT or SIGTERM (the signal is re-raised). `sandboxEnv` sets the CA for Node, curl, git and python clients; with `unbound` left at `refuse` no client needs the system bundle.
- `vitoproxy-npm.mjs`: the npm route (#1097). When a grant binds `github.com` or `api.github.com`, `withProxyCa` adds the alias `vitoproxy` to the CA's name constraints, starts the container with `VITO_NPM_ROUTE=1`, and the container serves a second TLS listener on `8444`: GET only (anything else is a 403), `Authorization`, `Cookie` and forwarded headers stripped, upstream `registry.npmjs.org`, one log line per request with no secret. The handle carries `npmRoute.env` (`npm_config_registry`, CA, and the alias kept off the proxy through `NO_PROXY`), else `npmRoute` is `null`. Checked live (#1097): a 539-package `npm ci` through the route exits 0 using 128 MB of the setup container's 1 GB `/tmp`; 542 proxy log lines, all reads, all 200, all `registry.npmjs.org`.
- `probe/vitoproxy-probe.mjs`: the opt-in live probe (`VITO_PROBE=1 node vito/credential-proxy/probe/vitoproxy-probe.mjs` from the repo root; skips without the variable or without docker). It builds the image, runs `withProxyCa` with a canary grant, puts a fake TLS upstream (certificate signed by the run CA) on a second network, and from sandbox containers on the internal network checks: `CONNECT` chains to the run CA, the secret is injected at the upstream (compared by digest), an unbound host is refused, the sandbox has no direct internet, `/ca` holds only `ca.crt`, the canary is absent from `docker inspect`, `docker top`, `docker logs` and the egress log, and the log records both requests without a value. The proxy's upstream trust for the fake upstream is the probe's own command (`NODE_EXTRA_CA_CERTS=/ca/ca.crt`), never the lifecycle or server.

## Mount inspection

The sandbox mount table (`test/fixtures/sandbox-mounts.txt`, from `mount | grep virtiofs` in an interactive sandbox) lists the workspace, the repo `.git`, and read-only config files: `~/.cezar`, `~/.colima` and the Keychain are absent. The cezar-fork checkout at `.scratch/cezar` is inside the workspace mount, so an interactive sandbox does see it; a Vito sandbox must not bind the workspace that way. The proxy's own bind mounts are pinned to the CA and the log directory.

- `vitoproxy-sandbox.mjs`: `sandboxMounts({workspace, sandboxCaDir, forbidden})` renders the Vito sandbox's bind mounts as an explicit two-entry list (the workspace read-write, the public CA read-only) and throws `VitoProxyError` for any source that is, contains or sits under `~/.cezar`, `~/.colima`, `~/Library/Keychains`, `~/.sandcastle-secrets`, a caller-named root (the proxy's CA key and log directories), or a `.scratch/cezar` checkout inside the workspace. Decision (#1066): the cezar-fork checkout is hidden from a Vito sandbox; point `workspace` at a tree that does not contain it. The launcher (#1068) and the Cezar container use the same pin.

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
- **Tests**: `test/vitoproxy/vitoproxy-*.test.mjs`.
- **Not built**: an image build and a live probe are separate human steps; wiring `generateRunCa` into a launcher is #1068.
