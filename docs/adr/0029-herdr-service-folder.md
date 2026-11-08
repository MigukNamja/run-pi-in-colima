# ADR-0029: The herdr pane service gets a folder — `herdr/`, the third ADR-0024 instance

**Status:** Accepted · 2026-11-07 · issue #385 (domain-contracts epic #360) · third instance of ADR-0024's pattern; rides ADR-0026's tree-level rule · supersedes nothing — no ADR ever recorded a location ruling for these modules, so there is no ruling to reopen · the `src/` + `test/` layout is ADR-0028's · executed by #386, whose guards this decision names · the four-section contract shape restated here is amended by ADR-0031 (`## Interface` is the fifth section)

The domain-contracts epic's navigability goal reached the pane service. **herdr** is the map's service 6 and seam 4 — the Mac-side supervisor's narrow broker, its degraded ladder, and the session-freshness bridge, plus the in-container client that reports pane state. The host-side half has the worst placement in the tree today: the same source is tracked **twice**.

| Module | Paths today | LOC each |
|---|---|---|
| broker | `bin/lib/tpl/herdr-broker.mjs.tpl` **and** `.sandcastle/herdr-broker.mjs` | 697 |
| degraded ladder | `bin/lib/tpl/herdr-ladder.mjs.tpl` **and** `.sandcastle/herdr-ladder.mjs` | 201 |
| session-freshness bridge | `bin/lib/tpl/herdr-working.mjs.tpl` **and** `.sandcastle/herdr-working.mjs` | 28 |

The two copies are byte-identical (a `diff` of each pair is empty) and the templates carry **no placeholders**, so `render_template` is a pure copy for all three. The duplication is not deliberate: it is the render pipeline applied to files that need no rendering. Seven suites (~2,950 lines: `herdrbroker` 1783, `herdrrestore` 432, `herdrladder` 325, `herdrrelease` 208, `herdrworking` 99, `herdrdocs` 70, `herdrtitle` 33) sit flat among ~95 in `test/`, and seam 4's only statement of record is `docs/architecture/domain-map.md` — a table of contents by its own rule, which defers to a folder README whenever one exists.

## The deletion test (ADR-0026)

The proposed unit `U` is `herdr/` holding seam 4's **host-side** sources, their suites, and the seam contract. Assume `U` is not built, and name each duty's carrier:

- **Sources in one navigable place.** No carrier. The modules live in `.sandcastle/` — the tree `--clean` deletes — and again in `bin/lib/tpl/`, a tree the map reserves for sources baked into the images, which these are not: they are host-side runner modules the TUI runner imports. Two paths, no ruling saying which is authoritative; the suites' own vocabulary (`TPL` versus `LIVE_MODULE` in `test/herdrbroker.test.mjs`, `test/herdrrestore.test.mjs`) is the only hint, and it is a test constant, not a decision.
- **Suites beside their sources.** No carrier. Seven flat suites; nothing joins them to their modules except an import line.
- **A contract in one place.** No carrier. Seam 4's contract is the map section alone, which per its own rule defers to a folder README whenever one exists.

Every duty lacks a carrier, so `U` passes. Passing is necessary, never sufficient: the pin-and-review cost decides the go, and the guard that prices it exists — `test/servicefolder.test.mjs` refuses a folder without its README sections, its `src/` and `test/`, and it refuses drift between a folder source and its rendered `.sandcastle/` copy.

## Decision

- **`herdr/` is the folder.** It receives `herdr-broker.mjs`, `herdr-ladder.mjs`, `herdr-working.mjs` in `src/`, their seven suites in `test/`, and a root `README.md` carrying seam 4's four-section contract.
- **One source, not three.** `bin/lib/tpl/herdr-*.mjs.tpl` is **deleted**. The modules were never image inputs, and keeping a third byte-identical copy beside the folder would make the move add weight instead of removing it. The interactive slice's `render_template` calls read `$SCRIPT_DIR/../herdr/src/herdr-<name>.mjs`; `render_template` stays the mechanism, so the render's placeholder check and the render-failure refusals survive unchanged.
- **The provisioned destination does not change.** Provisioned repos still receive `.sandcastle/herdr-broker.mjs`, `.sandcastle/herdr-ladder.mjs`, `.sandcastle/herdr-working.mjs`; `.sandcastle/tui.mts` keeps importing them from beside itself. The tracked `.sandcastle/` copies remain as rendered artifacts, byte-pinned to `herdr/src/`.
- **The guard sees the folder through the manifest, not through the AFK list.** `test/servicefolder.test.mjs` derives its folder set from the ship manifest; that authority today models only the AFK slice's verbatim copy. It is generalized **before** this move lands (#384), so a rendered-slice module is a first-class service module with a folder answer, and this move adds three names to that set rather than a second enumeration beside it.
- **Seam 4's contract moves into `herdr/README.md`**; the map's seam-4 section becomes the one-liner plus link that the map's own preamble promises for folder-bearing services.
- **`package.json` gains the folder's explicit globs** (`"herdr/test/*.test.mjs"`, in the test script and the coverage invocation) — never a recursive glob, which would sweep fixtures and rendered copies.

### What deliberately stays, and why

- **`.sandcastle/.pi/extensions/herdr-agent-state.ts` — the in-container client (396 lines).** It is the seam's other side, and its carrier already exists: it is a repo-owned tracked payload file, baked into the interactive image by `bin/lib/tpl/Dockerfile.tpl`'s `COPY .sandcastle/.pi/`, and provisioned into other repos by `provision_herdr_fork` (`bin/lib/interactiveslice.sh`), which copies it **only when absent** so a provisioned repo's tracked copy is never overwritten — the #374 class, fixed on the day it was reported. Moving the file into `herdr/src/` would turn it into a render: provisioning would rewrite a tracked file on every run (the flap #374 removed), or the image would need a second, service-aware COPY path while provisioned repos still receive the scaffold location. The contract's Index links both sides instead. A payload-provisioning model is a separate question, answered — if ever — by its own evidence.
- **`bin/lib/herdrrelease.sh`** — a shipped `bin/` entry whose path is a downstream interface (ADR-0027's rule for the AFK log modules, applied unchanged).
- **`.sandcastle/tui.mts` and `bin/lib/tpl/tui.mts.tpl`** — the TUI runner's wiring, which *imports* the pane service rather than being it; the same exclusion ADR-0027 made for `main.mts`.
- **`bin/lib/tpl/Dockerfile*.tpl`, `entrypoint.sh.tpl`** — image inputs proper, the "Image inputs" tree's actual population.

## Consequences

- **The pin set is the price, and it is named in #386:** `test/servicefolder.test.mjs` (README sections, `src/`/`test/`, byte-pin), `test/testglob.test.mjs` (the new glob), `test/shippedmanifest.test.mjs` (the rendered-slice set from #384), `test/templategolden.test.mjs` (the three render tests and the "every template has a golden" list repoint at `herdr/src/`; the frozen goldens themselves do not move), `test/scaffoldjs.test.mjs` (the three payload rows), `test/herdrbroker.test.mjs` and `test/herdrrestore.test.mjs` (their `TPL`/`LIVE_MODULE` constants), `test/interactiveslice.test.mjs` (the rendered-copy assertion and the fail-closed skeleton fixture), and `test/libcoveragemap.test.mjs` (owners for seven moved suites).
- **A byte-identical move leaves LOC unchanged**, and the complexity gate's axes are graph relations over modules, not directories: no option improves them. What actually improves is the count of *authoritative* copies of three modules — from two unnamed ones to one source plus one named, pinned render — and the review surface, which the scanner does not emit. Stated here, not hidden.
- **Editing rules flip for developers:** a change to the broker is made in `herdr/src/`, never in `.sandcastle/`; the drift pin refuses the wrong file. Re-provisioning (`bin/init-repo.sh . --skip-build`) is the render, and the stale untracked render is never a pin to move.
- **The relocation recipe gains the rendered-slice branch** (`docs/specs/service-relocation.md` step 6), because step 6 as written knows only the AFK copy list; #386 carries the edit so the recipe and the tree never disagree.
- **The map keeps counting four trees.** A service folder is not a fifth tree (ADR-0026): the "Service folder" row names the third instance, the "Image inputs" row loses the three entries that were never image inputs, and service 6's row gains its folder.
- **Later moves repeat `docs/specs/service-relocation.md` and nothing else.** This ADR is #386's per-instance evidence, not a new pattern.
