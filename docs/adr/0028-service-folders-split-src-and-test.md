# ADR-0028: Every service folder separates sources from suites — `src/` and `test/`

**Status:** Accepted · 2026-11-07 · epic #360 (domain-contracts) · amends the flat internal layout of ADR-0024 and ADR-0027; their location rulings stand, and the four-tree count of ADR-0026 is unchanged · the four-section contract shape it restates is amended by ADR-0031 (`## Interface` is the fifth section)

ADR-0024 and ADR-0027 concentrated each service's sources, suites and contract in one folder, and both deliberately left them flat: `credential-proxy/` and `afk-run/` interleave `*.mjs` with `*.test.mjs` beside the README. That was sufficient at two services and five modules each. It does not survive the next move: a reader scanning a service folder cannot tell a production module from a suite without the filename convention, and every new folder would re-decide the internal layout from whatever the last ticket happened to do. The owner asked for the separation explicitly so the pattern is identical when the next service earns a folder.

## The deletion test (ADR-0026)

The proposed unit `U` is the `src/` + `test/` split inside every service folder. Assume `U` is not built and name each duty's carrier:

- **A reader can tell production code from its suites by path.** No carrier. The flat folder carries only the `*.test.mjs` suffix, which is a naming convention rather than a location, and nothing enforces that the next folder follows it.
- **A uniform layout for the next service folder.** No carrier. `docs/specs/service-relocation.md` says "move the sources and their suites with them" but names no subfolders; the next move re-litigates the shape.
- **A guard that refuses a folder without both.** No carrier. `test/servicefolder.test.mjs` requires a README, a source and a suite, but accepts them anywhere in the folder.

Every duty lacks a carrier, so `U` passes. Passing is necessary, never sufficient: the pin-and-review cost is paid once here because the relocation recipe and the service-folder guard already exist and grow by one rule each.

## Decision

- **Every service folder carries two subfolders: `src/` for tracked production sources and `test/` for their suites.** The four-section `README.md` stays at the folder root — it is the contract of the folder, not of `src/`.
- **Applied now to both existing instances.** `afk-run/src/` receives `afklock.mjs`, `afkqueue.mjs`, `afksync.mjs`; `afk-run/test/` receives `afklock.test.mjs`, `afkqueue.test.mjs`, `afksyncrunner.test.mjs`. `credential-proxy/src/` receives `forwards.mjs`, `proxylifecycle.mjs`; `credential-proxy/test/` receives `forwards.test.mjs`, `proxylifecycle.test.mjs`. The moves are byte-identical; only paths change.
- **`shipmanifest_afk_source` keeps naming the service folder, not `src/`.** The folder is the unit the manifest maps; the ship step (`bin/lib/afkslice.sh`) appends `src/` when it locates the source. The provisioned destination is unchanged again: `.sandcastle/<module>`.
- **The guards enforce the shape.** `test/servicefolder.test.mjs` requires `src/` and `test/` in every service folder named by the manifest, requires each mapped module tracked at `<folder>/src/<module>`, and requires at least one suite under `<folder>/test/*.test.mjs`. `test/testglob.test.mjs` needs no rule change: `<folder>/test/*.test.mjs` is still a flat one-directory glob, and `package.json` names it explicitly for each folder.
- **Suites travel with their sources and recompute their relative paths.** A suite's repo-root arithmetic gains one `..`; its sibling imports become `../src/<module>.mjs`.
- **The rendered `.sandcastle/` copies are untouched.** They remain byte-pinned to `<folder>/src/<module>` and are still what a provisioned repo receives.

### What deliberately stays

- **The root `test/` tree.** It holds the repo-wide guards, provider suites and fixtures, not a service's suites; moving it is a separate decision with its own blast radius.
- **`bin/lib/` and the launch gates.** ADR-0024's exclusions are unchanged — they are shared modules, not service internals.

## Considered options

- **Flat folders, named by convention only.** Cheapest today, but the complaint that prompted this ADR returns with the next service, and the guard can never refuse a misplaced suite.
- **Suites in the root `test/` tree, sources in the service folder.** Rejected by ADR-0026 option (b): the suite stops travelling with the source it pins.
- **Literal `SRC/` and `TST/`.** Rejected: this repo names directories in lowercase, and uppercase spellings are indistinguishable from the lowercase ones on the default macOS filesystem — a convention that cannot be checked mechanically.
- **`src/` and `tst/`.** Rejected: an abbreviation whose only purpose is brevity reads as another acronym in a repo that already carries several; `test/` matches the root tree's word.

## Consequences

- Test imports, source reads and path pins repoint one level deeper: `test/afkslice.test.mjs`'s authority-named source map, `test/libcoveragemap.test.mjs`'s owner for `bin/migrate-proxy-stage1.sh`, `test/storebootstrap.test.mjs`, `test/lib/modelsmodes.mjs`, and the expected command string in `test/e2esmoke.test.mjs`.
- `package.json`'s test and coverage globs become `<folder>/test/*.test.mjs`; the e2e smoke's pinned copy of the test command follows.
- The map's "Service folder" row, both service READMEs, the relocation recipe, the GLOSSARY's path references and this ADR's siblings gain the subfolder names. ADR-0024 and ADR-0027 record the amendment in their status lines.
- A byte-identical move leaves LOC unchanged and no rendered copy moves, so no re-provision is needed; the complexity baseline is untouched because it tracks `bin/` shell modules only.
- Later moves repeat `docs/specs/service-relocation.md` and nothing else; this ADR is the per-convention evidence, not a new pattern.
