# ADR-0034: the enforcement model is one pinned inventory, and the `gates/` tree stays deferred

**Status:** Accepted · 2026-11-07 · epic #360, at the #393 navigability close-out · defers a top-level `gates/` tree (and an `evals/` twin) · the inventory is [`docs/architecture/gates.md`](../architecture/gates.md), pinned by [`test/gatesmap.test.mjs`](../../test/gatesmap.test.mjs) in both directions · the floor column's vocabulary is [ADR-0041](0041-a-floor-cell-is-a-falsifiable-claim.md)'s · relates ADR-0024's one-domain-at-a-time rule, ADR-0026's four trees and deletion test, ADR-0031's folder contract, ADR-0033's floor

The #360 work moved domain after domain into a folder: five service folders (`credential-proxy/`, `afk-run/`, `herdr/`, `tui-run/`, `vmguard/`), each with `src/`, `test/` and a five-section `README.md`. At the close-out, every shipped runtime module was inside one of them, and the next obvious tenant was missing. The question that ended the epic was therefore not "which service next" but "should *gates* become the next axis" — a top-level `gates/` holding one subfolder per gate (`gates/comments/`, `gates/secrets/`, `gates/complexity/`, …) and an `evals/` beside it.

The census answer is no, for now, and the reason is instructive: the gates are **already** laid out by the constraints of the tools that run them, and a `gates/` tree would be a diagram of co-location that does not exist.

## Decision

1. **The enforcement model is documented as an inventory, not relocated as a tree.** [`docs/architecture/gates.md`](../architecture/gates.md) carries one row per gate: what it judges, the exact executor command, every wiring site, which layer is the floor today, the refusal vocabulary, the owning suite, and the accepted residuals. It is the navigator's index for enforcement the way `host-tree.md` is for modules.
2. **The inventory is pinned executably, in both directions.** [`test/gatesmap.test.mjs`](../../test/gatesmap.test.mjs) derives its expectations from the wiring — `verify-local.sh --list`, the `.githooks/` and `.github/workflows/` directories, `package.json`'s gate scripts — and fails when a hook, workflow, step or script joins undocumented, and when a row names a path, workflow or suite that no longer exists. Prose that could ratify its own drift was rejected; the census is a test.
3. **A top-level `gates/` tree (and an `evals/` twin) is deferred, not rejected forever.** The reopening condition is stated below and it is a contract, not a mood.
4. **A gate that is genuinely directory-scale gets relocated on its own ticket**, under ADR-0024's one-at-a-time rule, and only after the folder category it needs exists. The comment gate is that case and is filed separately (#407's family).
5. **If `*-gate/` folders ever land, they are packages, not services.** No seam contract, no five-section service README, and the architecture map's tree row gains a clause saying so. Naming is the thing that kept #360 coherent; the suffix is how the map stays readable.

## Why the umbrella fails today

**It would hold two tenants and six empty rooms.** Of the eight enforcement surfaces in the census, exactly one is directory-scale: the comment gate, whose entry point and sixteen modules are 2,069 lines with three owning suites. Complexity is one 385-line script plus a baseline file. Secrets is config plus an external binary plus an extension that lives in the payload tree. Workflows and health have nothing in-repo at all. An umbrella directory would be a description of an aspiration, and the first reader to open `gates/secrets/` would find a directory holding two lines of TOML.

**The paths are pinned by the tools, so the layout would lie.** Git hooks run only from `core.hooksPath` (`.githooks/`); GitHub runs workflows only from `.github/workflows/`; npm runs scripts only from `package.json`. Every gate's wiring therefore *must* stay outside the umbrella. A `gates/comments/src/` would sit beside the four hardcoded sites that actually make the comment gate fire, and imply a co-location the runtime does not have.

**It fails the deletion test that ADR-0026 made the test for a folder.** Delete `gates/` and every gate still runs: hooks, workflows and npm scripts do not read it. That is the definition of a boundary that does not exist.

**It is a category tree, the shape already declined.** #365's options (b) and (c) proposed exactly this kind of "sort the files by kind" reorganisation and were declined for the same reason: it creates a fifth axis to navigate while the four real ones (services, host tree, payload, docs) are still being learned. The map has five top-level nouns; an umbrella adds a sixth that owns no runtime behaviour and no contract.

**An umbrella guard cannot be written today.** The reason relocation is worth doing is that a folder boundary is *guardable* — one suite constrains one folder's contract. A `gates/` tree's guard would have to know all eight gates' wiring, all of which stays outside it. The guard would be a second copy of the census that could drift from the census, which is the exact failure mode `gates.md`'s pin exists to prevent.

## The reopening condition

A directory-scale relocation is worth its cost when **two or more gates are directory-scale** *and* one of these holds:

- **an external contract** — gates are packaged or installed independently (a published linter, a gate consumed by provisioned repos), so the boundary is real for a reason other than tidiness;
- **committed eval artifacts consumed downstream** — the evals produce checked-in evidence that a provisioned repo reads, making an `evals/` folder a distribution unit rather than a label;
- **a shared guard or distribution boundary** — two directory-scale implementations must be released, versioned or tested together.

Absent one of those, the next directory-scale gate is relocated to its own top-level folder (`comment-gate/`, `complexity-gate/`) and the census stays the index. Two sibling folders do not make an umbrella; they make a convention, and a convention is cheaper than a tree that must justify every empty room.

## Consequences

- **The navigator answer for enforcement is a page, not a path.** `gates.md` is linked from `AGENTS.md`, `host-tree.md`, the architecture map's reading order and the workflows' README. The inventory is one hop from every place a reader would look for it.
- **The census must be maintained with the wiring.** This is the cost, and the pin makes it loud: adding a workflow, a hook or a verify-local step fails the suite until it has a row. That is the same bargain `libcoveragemap` and `workflowlint` already make.
- **`boundaries` drift becomes a test failure rather than a review note.** A renamed script, a deleted suite or a workflow moved out of tree fails with the doc named in the message, so a reader who trusted the page is never silently wrong.
- **The comment gate keeps living in `bin/lib/`** until its own ticket lands, including its four hardcoded call sites. That is a real navigability cost, accepted here so the umbrella decision does not have to be settled to pay it.
- **A `gates/` tree remains available later without rewriting anything.** The census rows are the design; turning `gates/comments/` into a real package would change wiring sites, not the table's shape.

## Considered options

- **Build `gates/` now, one subfolder per gate, subfolders only where code exists.** Rejected on the deletion test and the path constraints above: it documents a co-location that the hooks, workflows and npm scripts contradict, and leaves six rooms empty.
- **Build `gates/` with the wiring included** (hook stubs that `exec` into it, workflows that call into it, npm scripts that delegate). Rejected: it trades four hardcoded lines per gate for two indirections per gate, and the fail-closed hook now fails for a new reason — an extra hop that can be misconfigured — while ADR-0033 made exactly that hop pattern deliberate in `pre-push` for a real reason (one executor, not a tidier tree).
- **Extend `.github/workflows/README.md` instead of adding a page.** Rejected: workflows are one of four wiring layers. The census's point is that the same check is wired into a hook, a mirror step, a workflow and often a script — a workflow README cannot say which layer is the floor, and .github/ is a wiring location, not the model.
- **Relocate the comment gate as step two of this decision.** Rejected: it is the one case that would justify the umbrella, so sequencing it inside the umbrella decision made the umbrella's need circular. It is a separate ticket, blocked on nothing but its own prep.
- **One row per wiring site rather than per gate.** Rejected: the reader's question is "what refuses this change", not "how many files mention it". Wiring sites per row are a cell, not a table section.

## Applied today

- `docs/architecture/gates.md` — the inventory, the layer order, the evals, verify-local's exit vocabulary, the residuals.
- `test/gatesmap.test.mjs` — the both-directions pin.
- Pointers from `AGENTS.md`, `docs/architecture/host-tree.md`, `docs/architecture/domain-map.md` and `.github/workflows/README.md`.
- No file moves. The `comment-gate/` relocation and the host-only folder category it needs are a separate ticket.
