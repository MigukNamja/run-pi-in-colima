# credential-proxy

The credential-proxy keeps provider keys out of the sandboxes: model traffic is forwarded through a local proxy, and the sandboxes see only the declared forwards. This folder holds the service's tracked sources in `src/` and its tests in `test/`; the provisioned repos receive the lifecycle modules rendered at `.sandcastle/` (ADR-0024, ADR-0028).

## What crosses the seam

- **Sandbox → model proxy**: the forwards are the one env-name manifest — a sandbox receives exactly the names listed in the store's `forwards.env` and nothing else; what HTTP(S) may cross to an upstream is the sidecar's generated request surface (`haproxyConfig`), contracted in the Interface section below.
- **Host → store**: provider keys live in the credential-proxy store (machine-local, 0600, outside the repo — `provider-keys.env`, `providers.json`, `forwards.env`). Keys never enter a sandbox environment, a repo file, or an image.
- **Launch gates → lifecycle**: `bin/lib/launcherlib.sh` → `keygate.sh` / `envcheck.sh` verify the store before any launch; the provisioned `main.mts` calls `startProxyLifecycle()` at AFK start.

## Interface

The family in `src/` is one entry point plus topic siblings: `proxylifecycle.mjs` (the CLI entry — it carries the `main` guard and re-exports every public symbol), `proxylifecycle-shared.mjs` (the error type and the vocabulary constants), `proxylifecycle-derive.mjs`, `proxylifecycle-store.mjs`, `proxylifecycle-config.mjs`, `proxylifecycle-validate.mjs`, `proxylifecycle-docker.mjs`, `proxylifecycle-postmortem.mjs`, `proxylifecycle-lifecycle.mjs`, `proxylifecycle-migrate.mjs`, `proxylifecycle-bootstrap.mjs`, `proxylifecycle-smoke.mjs`, `proxylifecycle-cli.mjs` (the CLI wiring), and `forwards.mjs` (the sandbox forwards loader, consumed independently by the runners). Their public entry points — everything outside the folder consumes — are the symbols the provisioned runners import (`startProxyLifecycle`, `DEFAULT_STORE_DIR`, `loadForwards`, `planEnv`: `main.mts` rendered by `bin/lib/afkslice.sh`, `tui.mts` rendered from `tui-run/src/tui.mts.tpl` by `bin/lib/interactiveslice.sh`), the `FORWARDABLE_NAMES` vocabulary that `bin/lib/envcheck.sh`'s `env_forwardable_names` reads (the one bash-side consumer of an exported const), the `KEYLESS_SENTINEL` constant the repo-root helpers `test/storebootstrap.test.mjs` and `test/lib/modelsmodes.mjs` import to build keyless-mode fixtures outside the folder, the `NETWORK_ALIAS`, `PROXY_LABEL` and `PROXY_LABEL_STAGE` constants `vito/orchestrator/test/proxy.test.mjs` imports to pin the orchestrator's sidecar to this lifecycle's vocabulary (its fixture models.json dials the alias `llmproxy`; its assertion requires the sidecar to carry the docker labels `runpi.credproxy=stage1` the reaper filters on), and the 8-subcommand CLI below. Inside the folder the arrow points both ways: `proxylifecycle.mjs` calls `forwards.mjs`'s `checkForwards` (the `check-forwards` subcommand), and `forwards.mjs` raises `proxylifecycle.mjs`'s `ProxyConfigError` — the one error type both modules carry, and the refusal carrier everywhere below.

Every store-dir default — each subcommand's `--store-dir`, and every module call that omits `storeDir` (`startProxyLifecycle()`, `loadForwards()`, `loadStore`, `loadKeys`, `migrate`, `bootstrap`, `proxySmoke`) — resolves one way: explicit argument → `RPI_PROXY_STORE_DIR` → `DEFAULT_STORE_DIR` (`~/.sandcastle-secrets`). The rendered runners call the modules bare, so the override reaches the whole lifecycle — store, keys, sidecar and forwards — not one half of it.

**The CLI** — `node .sandcastle/proxylifecycle.mjs <subcommand>` (source `src/proxylifecycle.mjs`). Exit codes for every subcommand: 0 = done; 1 = refusal — a `ProxyConfigError`, message on stderr naming the remedy, key values never echoed; 2 = usage (unknown or missing subcommand).

| Subcommand | What it does | What its exit codes mean to the caller | Who calls it |
|---|---|---|---|
| `check [--store-dir DIR]` | Validates the store read-only: `providers.json` present, valid version-1 JSON, ≥1 provider, each with an `http(s)://` upstream, a 1024–65535 listener port, a boolean `local` when present, and an `apiKeyEnv` that is null or a NAME-shaped identifier; `provider-keys.env` present, 0600, no empty values. It does not read `forwards.env` — the gates pair it with their own bash-side forwards checks | 0 = store valid; **1 = the launch refusal, never a warning**; 2 = usage | `bin/lib/keygate.sh` (`kg_proxy_gate_checks`), `bin/lib/launcherlib.sh` (`launcher_preflight`), and the post-write verifications in `bin/migrate-proxy-stage1.sh` / `bin/lib/storebootstrap.sh` |
| `check-forwards [--store-dir DIR]` | Validates `forwards.env`: present, 0600, names on the `FORWARDABLE_NAMES` allowlist, non-empty values, required names present (default `GH_TOKEN`) | 0 = forwards valid; 1 = refusal; 2 = usage | `bin/lib/storebootstrap.sh`'s post-bootstrap verification; the launch gates do their forwards checks in bash (`env_require_forward`, the valued-line refusals), not through this CLI |
| `migrate --models PATH --env PATH [--store-dir DIR] [--dry-run] [--image TAG]` | Stage-1 migration: moves the legacy `.sandcastle/.env` provider keys into the store. With no store it derives one from `models.json` and keys it from the env file. With a store present it **extends** it: each env value for the store's key names is adopted into `provider-keys.env` (the env file wins, so a rotated key re-pasted into `.env` reaches the store on the next run), the moved lines are stripped from the env file (backup `.env.pre-proxy.bak` — written on the first strip, refreshed on every pass that strips), and `models.json` is rewritten to proxy mode. `--dry-run` prints the plan, writes nothing | 0 = migrated/extended/verified (or dry-run plan printed); 1 = refusal before any change | `bin/migrate-proxy-stage1.sh` |
| `bootstrap --models PATH [--store-dir DIR] [--rederive] [--print-required-keys] [--image TAG]` | Derives the store from a pre-proxy `models.json`, reads the key values from fd 0 (`NAME=value` lines — never argv), writes the store 0600 and rewrites `models.json`; never clobbers an existing store. `--print-required-keys` is the write-nothing pre-check | 0 = store written (or required key names printed); 1 = refusal before any secret is collected | `bin/lib/storebootstrap.sh` (pre-check, then the real run) driving `bin/bootstrap-store.sh` |
| `validate [--store-dir DIR \| --models PATH --env PATH] [--env-file PATH] [--image TAG]` | Runs `haproxy -c` over the generated config (local haproxy ≥ 2.5 if present, else the pinned docker image); an explicit acceptance step — the launcher preflight never needs it | 0 = config parses clean; 1 = rejected (output redacted) | none in-tree — deliberate pre-launch verification |
| `print-config [--store-dir DIR]` | Prints the generated `haproxy.cfg` (key placeholders `${NAME}`, never values) | 0 = printed; 1 = store refusal | none in-tree — inspection aid |
| `smoke [--store-dir DIR] [--keep]` | End to end: validate, start the sidecar, probe `/v1/models` on **every** provider from inside the per-run network, tear down (`--keep` skips teardown) | 0 = PASS — every provider answered 2xx; 1 = FAIL or DEGRADED — any non-2xx (a 5xx means a listener is up but its upstream path is broken; do not proceed to the TUI) | none in-tree — the manual health check |
| `reap` | Removes stage-1-labelled docker artifacts — containers not running, networks empty — older than the 15-minute age gate | 0 = ran (removal counts reported) | none in-tree — the remedy the failure texts name |

**`startProxyLifecycle({ storeDir?, docker? })`** — the runners' entry point:

- **Creates** the per-run docker network `rpi-proxy-<runId>` and the haproxy sidecar container of the same name on it — network alias `llmproxy`, `--env-file provider-keys.env` so the sidecar alone holds the key values; the generated config is copied in and verified byte-for-byte (sha256) before start.
- **Returns** `{ network, container, ports, baseUrlFor(name), teardown, runId, configDir }`: the sandbox joins `network`; `baseUrlFor(name)` → `http://llmproxy:<port>/v1` is the addr the sandbox dials; the ports were fixed once at store derivation (providers sorted alphabetically from `DEFAULT_PORT_BASE` 8081) and live in `providers.json`.
- **`teardown()`** is idempotent: removes the sidecar, the network and the temp config dir; a failed removal is reported on stderr and left to the reaper. Both runners call it in a `finally`; SIGINT/SIGTERM hook it.
- **Refuses** an invalid store or key file (the same checks as `check`, plus each provider's declared key present), and a sidecar that does not stay up.

**The generated request surface** — `haproxyConfig(store, keys)` renders the sidecar's `haproxy.cfg`; it is the proxy's HTTP contract of record, per provider listener:

- **URIs are normalised first, then the encoded-separator refusal** — fragment strip, strict percent-decode of unreserved characters, slash merge, dot and dot-dot removal run before any path check; any `%2f`/`%5c` still present after normalisation is denied with 403.
- **The method/path allowlist is 403-closed** — only `POST` on `/v1/chat/completions`, `/v1/completions` and `/v1/messages`, and `GET` on `/v1/models`, are admitted; every other method/path pair is denied with 403. A **local** upstream host (by `isLocalUpstream` — loopback, RFC1918, link-local, `host.docker.internal`) additionally admits `GET /health` and `/props`; locality follows the upstream URL itself, never the stored `local` flag.
- **Forwarding headers are deleted, `Host` rewritten** — every `X-Forwarded-*` header (the delete matches by prefix) and `Forwarded` are deleted; `Host` is set to the provider's upstream host, with its port when the upstream declares one.
- **Key headers are the sidecar's to place** — a provider with an `apiKeyEnv` gets `Authorization: Bearer <key>` set (the value reads from `provider-keys.env` through the sidecar's `--env-file`, never the sandbox) and `x-api-key` deleted; a keyless provider (no `apiKeyEnv`) has **both** `Authorization` and `x-api-key` deleted, so a sandboxed client cannot smuggle its own credential.
- **TLS posture** — the upstream **scheme** chooses the transport: an `https://` upstream is reached over TLS with `ssl verify required` against the system CA bundle and `sni` pinned to the provider host; an `http://` upstream is plain HTTP. The store's `local` flag is validated data (a bare boolean, refused otherwise), never the transport switch.

**`loadForwards({ storeDir?, exclude? })`** (forwards.mjs) → `name → value` read from the store's `forwards.env`: 0600 required, empty values refused, names off the `FORWARDABLE_NAMES` allowlist dropped with a stderr note, `exclude` removed, missing file → `{}`.

**`planEnv({ declared, forwards, exclude })`** (forwards.mjs) → `{ forwarded, toDelete, undeclared }`: `forwarded` is declared ∩ supplied; `toDelete` is every declared name, and the runner applies it *before* filling `forwarded` — delete-before-ambient-fill, so a declared name can never fall through to an ambient host value (ADR-0002, ADR-0022). It refuses through `ProxyConfigError` before any plan is returned: a declared name that is not a shell-shaped identifier; a declared name on the process-critical denylist (`AMBIENT_DENYLIST`) — refused for deletion *and* forwarding, since deleting it would break the runner's own process; and a declared-and-supplied name whose supplied value is empty.

**State the service owns**

- `~/.sandcastle-secrets/` (`DEFAULT_STORE_DIR`, 0700) — written only by `bootstrap`/`migrate` (through `bin/bootstrap-store.sh` / `bin/migrate-proxy-stage1.sh`), read by the gates, the runners and this lifecycle: `providers.json` (0600; the version-1 store — per-provider upstream, listener port, key name, local flag; format owned by `deriveStoreFromModels`), `provider-keys.env` (0600; the only copy of the real provider keys, mounted into the sidecar), `forwards.env` (0600; the forward manifest, validated by `checkForwards`), `.env.pre-proxy.bak` (migrate's backup of the env file — written on the first key-moving pass, refreshed whenever a later pass moves keys).
- Per-run docker artifacts — the `rpi-proxy-<runId>` network + container, labelled `runpi.credproxy=stage1` (marks stage-1 artifacts for `reap`) and `runpi.credproxy-start=<epoch>` (its 15-minute age gate); reachable as `llmproxy` only inside that network.
- `.sandcastle/models.json` — rewritten to proxy mode by `proxyModelsDoc` (baseUrls → `http://llmproxy:<port>/v1`, key references → the `no key required` sentinel); the original upstreams survive only in the store.

**Refusal semantics**

- Everything refuses through one type, `ProxyConfigError`, whose message names the file and the remedy script and never a key value; the runners die on it at start, before any sandbox exists.
- The launch refusal is `check`'s non-zero exit in the gates — refusal, never warning — paired with the bash-side forwards checks (`env_require_forward GH_TOKEN`, the provider-key and valued-line refusals in `bin/lib/envcheck.sh`).
- No forwards in the store → the runner dies at start before any model traffic (`main.mts:35`; `tui.mts` the same).
- A failed sidecar start leaves the corpse for post-mortem — "container and network left in place for post-mortem — the age-gated reaper (`node .sandcastle/proxylifecycle.mjs reap`) collects them".

**Covered by**: `test/proxylifecycle.test.mjs` (the CLI subcommands and `startProxyLifecycle`, offline with docker injected, plus the rendered-copy parity pin), `test/forwards.test.mjs` (`loadForwards`/`planEnv`/`checkForwards`/the allowlist); the caller side: `test/envcheck.test.mjs`, `test/keygatephase.test.mjs`, `test/refusalshape.test.mjs` (the launch refusals), `test/storebootstrap.test.mjs` (bootstrap/check/check-forwards through the wrapper).

## Invariants

- `FORWARDABLE_NAMES` in `forwards.mjs` is the vocabulary of forwardable names — a name outside it needs a deliberate change here, never a store edit.
- A provider key in `forwards.env` refuses the launch (the forward channel must not become a key channel).
- `AMBIENT_DENYLIST` in `forwards.mjs` is the process-critical floor: a declared forward naming any entry on it is refused outright — never deleted from the runner's environment, never forwarded.
- The tracked `.sandcastle/proxylifecycle.mjs` and `.sandcastle/forwards.mjs` are rendered copies of this folder — edit `src/` here and re-provision (`bin/init-repo.sh`); the parity pin in `test/proxylifecycle.test.mjs` refuses a drifted copy.

## Error modes

- Store absent / invalid / missing keys → the launch gates refuse, naming `bin/bootstrap-store.sh` (fresh host) or `bin/migrate-proxy-stage1.sh` (old `.sandcastle/.env`).
- A provider key rotated after stage 1 reaches the store by re-pasting `KEY=value` into `.sandcastle/.env` and re-running `bin/migrate-proxy-stage1.sh` — the extend pass adopts the fresh value into `provider-keys.env`, strips the line, and refreshes `.env.pre-proxy.bak`; a re-run that finds no key lines is a pure verify.
- A hand-edited `providers.json` field that fails `check` (a non-boolean `local`, a malformed `apiKeyEnv`, a non-http(s) or unparseable upstream) refuses the launch naming the file and the field — the hand-edit path above is validated, not trusted.
- No forwards in the store → the provisioned `main.mts` dies at start before any model traffic.
- `bootstrap` against a proxy-shaped `models.json` (a provider baseUrl already points at `llmproxy`) → refused with the recovery advice: the real upstreams are unrecoverable from the repo once stage 1 has run — copy the pre-migration baseUrls back from the host pi config or re-paste them into `models.json`, then re-run. `--rederive` is refused from anything but a pre-proxy file — the same proxy-shape check runs with or without the flag.
- `migrate` over an existing store with a provider declared in `models.json` but absent from the store → refused before any rewrite; add the provider to `providers.json` (upstream, port, apiKeyEnv, local) or delete the store and re-derive.

## Index

- **ADRs**: 0020 (credential proxy, declared-name forward), 0021 (gates stay in `bin/lib`, provisioned seam), 0024 (this folder; supersedes 0021's location ruling), 0028 (`src/` + `test/`).
- **Spec**: `docs/specs/install-refactor.md` (store layout, migration ladder).
- **Suites**: `node --test "credential-proxy/test/*.test.mjs"` from the repo root (the root sweep `npm test` includes the same glob; `test/testglob.test.mjs` guards the glob list).
- **Tests**: `test/proxylifecycle.test.mjs` (end-to-end offline lifecycle, parity pin), `test/forwards.test.mjs` (forward manifest + env planning), plus gate suites `test/envcheck.test.mjs`, `test/keygatephase.test.mjs`, and `test/refusalshape.test.mjs` (the launch refusals).
- **Code, other side of the seam**: launch gates in `bin/lib/` (`envcheck.sh`, `keygate.sh`, `launcherlib.sh` — shared with legacy-credential mode); remedies in `bin/` (`bootstrap-store.sh`, `migrate-proxy-stage1.sh`).
