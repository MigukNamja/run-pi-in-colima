# ADR-0027: The AFK runner's modules get a folder — `afk-run/`, the second ADR-0024 instance

**Status:** Accepted · 2026-11-07 · issue #380 (domain-contracts epic #360) · second instance of ADR-0024's pattern; rides ADR-0026's tree-level rule · supersedes nothing — no ADR ever recorded a location ruling for these modules, so there is no ruling to reopen; ADR-0026 supplies the rule this pass is argued against · the flat internal layout is amended by ADR-0028 (`src/` + `test/`) · the four-section contract shape restated here is amended by ADR-0031 (`## Interface` is the fifth section)

The domain-contracts epic's navigability goal reached the AFK runner. Its repo-owned modules live in `.sandcastle/`, the tree `bin/lib/shipmanifest.sh` removes wholesale on `--clean`; their suites sat flat in `test/` among ~95 others; and the only statement of what crosses seam 2 was `docs/architecture/domain-map.md` — a table of contents by its own rule, not an authoritative contract. This is the navigability gap ADR-0024 weighed for the model proxy, one service over, and ADR-0026 made the standing rule for.

## The deletion test (ADR-0026)

The proposed unit `U` is `afk-run/` holding the queue loop, the end-of-run sync and the single-flight lock with their suites and contract. Assume `U` is not built, and name each duty's carrier:

- **Sources in one navigable place.** No carrier. The modules survive in the disposable plumbing directory that `--clean` deletes; `AFK_MODULES_SHIPPED` names them but says neither what they are nor where their contract lives.
- **Suites beside their sources.** No carrier. `afkqueue`, `afksyncrunner` and `afklock` are three of ~95 flat suites; nothing joins them to the modules they pin except an import line.
- **A contract in one place.** No carrier. Seam 2's only contract is the map section, which per its own rule defers to a folder README whenever one exists.

Every duty lacks a carrier, so `U` passes. Passing is necessary, never sufficient: the pin-and-review cost decides the go, and it is paid here because the ship mapping already exists as the connective tissue (ADR-0024) and the byte-pin guard (`test/servicefolder.test.mjs`) already enforces the rendered copies.

## Decision

- **`afk-run/` is the folder.** It receives `afkqueue.mjs`, `afksync.mjs`, `afklock.mjs`, their suites (`afkqueue.test.mjs`, `afksyncrunner.test.mjs`, `afklock.test.mjs`), and `README.md` in #361's four-section shape.
- **The provisioned destination does not change.** Provisioned repos still receive `.sandcastle/afkqueue.mjs`, `.sandcastle/afksync.mjs` and `.sandcastle/afklock.mjs`; `main.mts` keeps importing `./afkqueue.mjs` and `./afklock.mjs` from beside itself. Only the installer-side source of the copy moves. `shipmanifest_afk_source` grows one branch naming the three modules as `afk-run`.
- **The tracked `.sandcastle/` copies stay.** They become rendered artifacts, byte-pinned to their sources by `test/servicefolder.test.mjs`; edit the folder and re-provision, never the copy.
- **`package.json` gains the folder's explicit globs** — `"afk-run/*.test.mjs"` for both the test script and the coverage invocation; never a recursive glob, which would sweep rendered copies and fixtures.
- **The map's "Service folder" row names the second instance**, and seam 2's Index links this README while the map keeps the seam contract. The tree count stays four (ADR-0026).

### What deliberately stays, and why

- **`.sandcastle/main.mts`** — not repo-owned. It is the vendored stock runner that the installer copies and then rewrites (`parameterize.awk` plus the wiring pass in `bin/lib/afkslice.sh`); moving it would re-open provisioning and split the scaffold tree's own payload from its template. The scaffold tree is where the provisioned runner lives.
- **`bin/afk.sh`** — rendered from `bin/lib/tpl/afk.sh.tpl`. ADR-0004 keeps human entry points in `bin/`.
- **`bin/lib/afksync.sh`, `afklog.awk`, `afkmark.mjs`, `afkreport.sh`, `afklogrotate.sh`, `afkrunlog.sh`** — shipped `bin/` entries whose paths are a downstream interface; their suites stay in `test/`. Moving them would relocate shipped paths, not concentrate a service.
- **`bin/afk-doctor.sh`, the launch gates, the store, and `bin/lib/afkslice.sh`** — the doctor is a separate host-side state machine that invokes the launcher rather than the runner modules; the gates and the store are shared with the interactive slice (ADR-0024's exclusions); `afkslice.sh` is provisioning.

## Consequences

- In-repo `.sandcastle/` copies of the three modules must not be edited directly: edit `afk-run/` and re-provision; the byte-pin refuses a drifted copy.
- Test imports and source reads repoint at `afk-run/`; `test/afkslice.test.mjs`'s authority-named source map gains the three entries, so the ship-closure test compares landed bytes against the folder rather than the rendered copy.
- `test/shippedmanifest.test.mjs`'s mapping expectation is re-frozen inside the move's commit (the report line now reads `afk-run` for the three modules). No refusal site moved, so `test/refusalshape.test.mjs`'s census is unchanged.
- A byte-identical move leaves LOC unchanged; the complexity gate's baseline follows only `bin/` shell modules, and the one added `shipmanifest_afk_source` branch is the sole rebaseline candidate.
- Later moves repeat `docs/specs/service-relocation.md` and nothing else; this ADR is the per-instance evidence, not a new pattern.
