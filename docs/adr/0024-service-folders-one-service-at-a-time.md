# Service folders land one service at a time — credential-proxy first (reopens ADR-0021's location ruling)

**Status:** Accepted · 2026-11-05 · supersedes the location ruling of ADR-0021 through the reopening path that ADR named · epic #360 · the pattern is generalized tree-wide by ADR-0026 (four trees stand; a folder is earned through the deletion test) · the flat internal layout is amended by ADR-0028 (`src/` + `test/`) · the four-section contract shape is amended by ADR-0031 (`## Interface` is the fifth section)

The DDD initiative (#360) set a goal ADR-0021 did not weigh: whole-repo navigability — a reader, human or LLM, should find a service's tracked sources, tests, and contract in one folder. ADR-0021 rejected `/credential-proxy` when the goal was service testability and correctly found that property already held; that verdict stands for its goal. This ADR re-opens the location ruling for the navigability goal and fixes the migration shape, starting with the credential proxy.

## Decision

- Tracked sources move to a top-level service folder. First instance: `credential-proxy/` receives `proxylifecycle.mjs`, `forwards.mjs`, their two suites, and a README that carries the service contract (story #361's format).
- The provisioned destination is unchanged: provisioned repos still receive `.sandcastle/proxylifecycle.mjs` and `forwards.mjs`. ADR-0021's cost warning — "a move would rewrite provisioned-file paths" — is answered by not rewriting them: the ship source→destination mapping lives in `bin/lib/shipmanifest.sh` (the single authority per #363) and grows one branch per service move.
- The tracked `.sandcastle/` copies of moved modules become rendered artifacts, byte-pinned to their sources by the service's own suite — the model the tpl renders (ADR-0004's amendment) and `regenerationparity` already established. The pin lives in `proxylifecycle.test.mjs`, where the module's developers already look.
- What deliberately stays: the launch gates (`envcheck.sh` / `keygate.sh` / `launcherlib.sh` — shared with legacy-credential mode; splitting them is not an incremental move), `bin/migrate-proxy-stage1.sh` and `bin/bootstrap-store.sh` (ADR-0004 keeps user-typed remedies in `bin/`; relocating them drags eight die texts, census pins, and smoke copies), and the store itself (machine-local data, outside the repo).
- Each later service re-opens its own location through this pattern with its own evidence. A service whose folder would only re-state what tests already pin dies at the deletion test, as ADR-0021 reasoned.

## Considered options

- **Keep ADR-0021's arrangement** (no folders): cheapest, but the navigability goal stays unmet and tracked source keeps living in the disposable plumbing directory that ADR-0004 moved human entry points out of.
- **Move a whole domain at once** (gates, scripts, sources): rejected — the shared gates make it non-incremental and the blast radius crosses the launch domain.
- **Big-bang re-org of all services**: rejected — it forgoes the validate-between-moves discipline this ADR exists to establish.

## Consequences

- In-repo `.sandcastle/` copies of moved modules must not be edited directly: edit the service folder and re-provision; the parity pin refuses a drifted copy.
- `package.json`'s test script gains one explicit glob pattern per service folder (`credential-proxy/*.test.mjs` today) — never a recursive glob, which silently sweeps rendered copies and fixtures.
- Census and path-table re-freezes land inside each move's commit, recorded there.
- ADR-0021's closing sentence ("the domain boundary remains the provisioned seam") is amended: the boundary is the service folder plus the provisioned destination it renders to, with the ship mapping as the connective tissue.
