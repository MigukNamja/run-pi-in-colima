# Relocating a service into its own folder

The mechanical recipe behind ADR-0024. First executed on #366 for `credential-proxy/`; every later move repeats these steps and nothing else. The guards named in each step are the ones that go red when the step is missed, so a missed step fails in the agent's sandbox rather than on the human's Mac.

Read ADR-0024 first. It holds the ruling (what moves, what deliberately stays, what the boundary is); this file holds the order of operations. Read ADR-0026 second: it holds the tree-level rule every later move rides — four trees stand, and the folder is earned only by passing the deletion test defined there — and the move's own ADR names that pass. Read ADR-0028 third: every service folder separates its tracked sources into `src/` and its suites into `test/`, with the contract `README.md` at the folder root.

## Before any file moves

1. **Reopen the location ruling through the ADR that made it** — a new ADR that supersedes it by name, plus the superseded ADR's status line recording the supersession. Never move files first and document after: the ruling is what makes the destination arguable, and without it the next session re-litigates the folder.
2. **Land any shared-authority change the move depends on, red-first** (#366 needed #363: the shipped-module list in `bin/lib/shipmanifest.sh` as one authority, with a net that went red before the move). A move on top of an unowned list just relocates the ambiguity.
3. **Decide the exclusions explicitly.** Shared gates, `bin/` remedies, and machine-local data stay where they are (ADR-0004, ADR-0021). Write the reason into the new ADR's decision list — the exclusions are the part a later reader most wants explained.

## The move

4. **Copy the sources byte-identically into `<folder>/src/`**, and move their suites into `<folder>/test/`. Sources and tests live together or the navigation goal is unmet; the two subfolders are not optional (ADR-0028).
5. **Write `<folder>/README.md`** at the folder root — the service contract (#361's format). It is a guard, not decoration: `test/servicefolder.test.mjs` requires the four sections (`What crosses the seam`, `Invariants`, `Error modes`, `Index`) and refuses a folder without `src/` and `test/`.
6. **Add one branch to `shipmanifest_service_source`** naming the service folder (not `src/`) for the modules that ship from it. Verbatim-copy modules (the AFK slice) join `AFK_MODULES_SHIPPED` and answer through `shipmanifest_afk_source`; rendered modules join `RENDERED_SERVICE_MODULES` and answer through `shipmanifest_service_source`'s folder branch (ADR-0029), and the interactive slice's `render_template` calls read the folder source directly. A rendered module whose source carries placeholders keeps the `.tpl` suffix inside `src/` — `<folder>/src/<module>.tpl` is the tracked production source, the suffix being the visible render-input marker (ADR-0030); the folder README written in step 5 states which life is the source. The mapping is the connective tissue: the provisioned destination does not change, so a provisioned repo sees the same tree it always did; the ship step appends `src/` when it locates the tracked source.
7. **Keep the tracked `.sandcastle/<module>` copies.** They become rendered artifacts, not sources. For copy- or render-as-copy-shipped modules, `test/servicefolder.test.mjs` refuses drift byte-for-byte. For a rendered module whose source carries placeholders, the pin is render-equivalence instead: render `<folder>/src/<module>.tpl` with the frozen value set (`bin/lib/render.sh` + `bin/lib/sentences.sh` plus the slice's `seam_*_render_values`) and refuse drift against the frozen golden in `test/fixtures/templates/` — the same machinery and reference bytes templategolden uses, never a second renderer, so the two suites cannot disagree about what a correct render is (first instance: `tui-run`, ADR-0030).
8. **Add the folder's explicit test glob** to `package.json` (`"<folder>/test/*.test.mjs"` — never a recursive glob, which sweeps rendered copies and fixtures). `test/testglob.test.mjs` goes red if you forget.
9. **Repoint the test imports** at `<folder>/src/` sources, and check the downstream registries that name paths: the `#194` coverage map's owner derivation (an owner containing `/` resolves from the repo root — name it `<folder>/test/<suite>`), the census tables, and any launch-refusal path list. Grep the old path before declaring the move done.

## Validate

10. **Offline suite**, then the **macOS suite**. CI runs both (`test.yml` on ubuntu, `macos.yml` on macOS) — the macOS job is what keeps a BSD-shaped fixture from reaching a human's terminal, so treat a red there as a code problem, not a flake.
11. **The e2e smoke on a docker host** (`RPI_E2E=1 bash test/e2e/smoke.sh`) — the sandbox has no daemon, so this is the one step that needs the human.
12. **Re-provision** (`bin/init-repo.sh . --skip-build`) so the rendered copies, template drift, and the Dockerfile freshness pin all settle. A stale untracked render is a false red; the re-provision is its remedy, not a pin to move.

## What the first instance cost, as a warning

#366's move commit took twenty minutes. The eight waves after it were all host-portability fixtures — GNU-vs-BSD flags, `/usr/local/bin` versus Homebrew's `/opt/homebrew/bin`, raw versus realpath temp roots, fixed sleeps standing in for observables — plus two product bugs only the Mac could expose. The lesson is not "test on macOS more": it is that a relocation ticket measures the relocation only if the host suite is green *before* the move starts. Establish that baseline first, on its own ticket if need be.
