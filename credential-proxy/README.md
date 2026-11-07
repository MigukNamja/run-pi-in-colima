# credential-proxy

The credential-proxy keeps provider keys out of the sandboxes: model traffic is forwarded through a local proxy, and the sandboxes see only the declared forwards. This folder holds the service's tracked sources in `src/` and its tests in `test/`; the provisioned repos receive the lifecycle modules rendered at `.sandcastle/` (ADR-0024, ADR-0028).

## What crosses the seam

- **Sandbox → model proxy**: HTTP(S) traffic for declared forwards only. The forwards are the one manifest — a sandbox receives exactly the names listed in the store's `forwards.env` and nothing else.
- **Host → store**: provider keys live in the credential-proxy store (machine-local, 0600, outside the repo — `provider-keys.env`, `providers.json`, `forwards.env`). Keys never enter a sandbox environment, a repo file, or an image.
- **Launch gates → lifecycle**: `bin/lib/launcherlib.sh` → `keygate.sh` / `envcheck.sh` verify the store before any launch; the provisioned `main.mts` calls `startProxyLifecycle()` at AFK start.

## Invariants

- `FORWARDABLE_NAMES` in `forwards.mjs` is the vocabulary of forwardable names — a name outside it needs a deliberate change here, never a store edit.
- A provider key in `forwards.env` refuses the launch (the forward channel must not become a key channel).
- The tracked `.sandcastle/proxylifecycle.mjs` and `.sandcastle/forwards.mjs` are rendered copies of this folder — edit `src/` here and re-provision (`bin/init-repo.sh`); the parity pin in `test/proxylifecycle.test.mjs` refuses a drifted copy.

## Error modes

- Store absent / invalid / missing keys → the launch gates refuse, naming `bin/bootstrap-store.sh` (fresh host) or `bin/migrate-proxy-stage1.sh` (old `.sandcastle/.env`).
- No forwards in the store → the provisioned `main.mts` dies at start before any model traffic.

## Index

- **ADRs**: 0020 (credential proxy, declared-name forward), 0021 (gates stay in `bin/lib`, provisioned seam), 0024 (this folder; supersedes 0021's location ruling), 0028 (`src/` + `test/`).
- **Spec**: `docs/specs/install-refactor.md` (store layout, migration ladder).
- **Tests**: `test/proxylifecycle.test.mjs` (end-to-end offline lifecycle, parity pin), `test/forwards.test.mjs` (forward manifest + env planning), plus gate suites `test/envcheck.test.mjs`, `test/keygatephase.test.mjs`, and `test/refusalshape.test.mjs` (the launch refusals).
- **Code, other side of the seam**: launch gates in `bin/lib/` (`envcheck.sh`, `keygate.sh`, `launcherlib.sh` — shared with legacy-credential mode); remedies in `bin/` (`bootstrap-store.sh`, `migrate-proxy-stage1.sh`).
