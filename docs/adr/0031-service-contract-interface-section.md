# ADR-0031: The service contract carries an interface section

**Status:** Accepted · 2026-11-07 · epic #393 (the navigability follow-on to #360) · amends the "four-section" wording of ADR-0024 and ADR-0028, step 5 of `docs/specs/service-relocation.md`, the header rule in `docs/architecture/domain-map.md`, and the GLOSSARY's *seam* and *service contract* entries · enforcement is #402's ticket, deliberately after the four backfills — no guard is edited here · amended by ADR-0035 (#421): the `Interface` section's caller destructures gain a behavioural suite, narrowing "review catches the rest" for seven handles

The service-contract shape — `## What crosses the seam`, `## Invariants`, `## Error modes`, `## Index` — has **no ADR owner**. It is carried by story #361's "format", one clause each in ADR-0024 and ADR-0028, step 5 of `docs/specs/service-relocation.md`, and `test/servicefolder.test.mjs`. Every one of those is a carrier of the *layout*; none rules the *contents*. That is why the 2026-11-07 audit of the three landed folders found the contracts strong on behaviour at the seam and silent on the interface: `credential-proxy/src/proxylifecycle.mjs` is an 8-subcommand CLI whose `check` exit code **is** the launch refusal consumed by `bin/lib/keygate.sh:10`, `bin/lib/launcherlib.sh:76`, `bin/migrate-proxy-stage1.sh:52` and `bin/lib/storebootstrap.sh:76`, and seam 3's contract of record never names it. `afk-run/src/afkqueue.mjs` exports `runQueue`, whose option object decides the pick order, the sync gates and the lock; its README never enumerates it. `herdr/src/herdr-broker.mjs` exports `startHerdrBroker`; `GLOSSARY.md` carries none of these names.

The gap is one section, and adding a fifth section to a shape needs a proprietor: the repo's own precedent (ADR-0028 amended ADR-0024 and ADR-0027) is that the proprietor names what it amends.

## The deletion test (ADR-0026), applied to the section

The proposed unit `U` is `## Interface` as a ruled section of the service contract. Assume `U` is not built, and name each duty's carrier:

- **A reader learns what the folder's code offers without reading the code.** No carrier. The four sections describe the boundary, the invariants, the failures and a link list; a folder's central nouns — its CLI, its option objects, its store — appear only if the author happened to mention them, which the audit found inconsistent across all four folders.
- **A rule for what belongs in that list.** No carrier. "Everything exported" is 89 symbols across the nine modules and is stale the first time a helper is added; "whatever the author likes" is what produced the current silence.
- **A pin that a renamed subcommand cannot leave the README green and wrong.** No carrier. `test/servicefolder.test.mjs` checks headings and file presence, so today a dropped invariant or a renamed subcommand passes.

Every duty lacks a carrier, so `U` passes. Passing is necessary, never sufficient: the pin cost is paid once here and once in #402, because the folder guard, the relocation recipe and the folder READMEs already exist and grow by one section each.

## Decision

- **The shape is five sections.** `## Interface` sits between `## What crosses the seam` and `## Invariants`: what the seam carries, then what the folder's code offers, then the invariant that must hold, then the failure modes, then the index. Every service folder's `README.md` carries all five.
- **"Public entry point" is mechanical, not editorial.** A symbol is public when either (a) something outside the folder imports it — a consumer under `git grep '<module>'` outside `<folder>/` and outside `<folder>/test/` — or (b) it is reachable as a CLI subcommand of a module the folder ships. Everything else is implementation and must not be listed. The section is curated, never an export dump.
- **The tracked `.sandcastle/<module>` artifacts are not consumers.** They are byte- or render-pinned copies of `<folder>/src/` (ADR-0024/0028/0030); counting them as importers double-counts the template or slice script that produces them. The consumer set is the tracked `.mts`/`.ts` sources plus the import lines a render script emits (`bin/lib/afkslice.sh` prints `import { runQueue } from "./afkqueue.mjs";` into the provisioned runner).
- **The section states, for each public entry point:** inputs and outputs in one line, the side effects it owns (files, containers, networks, processes, git refs), and its refusal/failure semantics. For a module with a CLI: the subcommand list, the flags each takes, and what each exit code means *to its caller* — `proxylifecycle check`'s non-zero exit is the launch refusal, not a diagnostic.
- **Persistent state the service owns is named here** — the store directory and its files, the lock directory, the channel marker, `afk/staging` — with where it lives and who may write it.
- **Where prose is pinned elsewhere, the README points instead of duplicating.** herdr's operator duties stay in the root `README.md` under `herdr/test/herdrdocs.test.mjs`; `herdr/README.md`'s Interface section must say where they are, not restate them. Two authorities for one paragraph is the failure this rule exists to prevent.
- **The map-carried contracts keep four sections.** Where a seam's service has no folder, the domain map carries its contract and there is no folder interface to enumerate; the map's rule already makes a folder's contract authoritative over its own seam summary. A seam that later earns a folder gains the section through the relocation recipe.
- **Enforcement is name-presence over three classes, and it is a separate ticket** (#402, after the four backfills, because the guard's fix and its evidence are one commit): every README-named module path exists; every public entry point derived by the mechanical rule above is named, with a per-folder non-empty floor so a rename cannot leave the guard vacuously green; every `case "…"` subcommand token of a shipped CLI module appears in the README.

### Considered options

- **An `^export` completeness check over `src/`.** Rejected: it passes on stale prose, punishes refactoring with a docs edit, and lists helpers the seam never consumes — a reader gets 89 lines and still cannot find the refusal.
- **A generator that emits the section from the sources.** Rejected: this repo has no build step, and a generator plus a staleness check is heavier than the assertion while producing prose no author curates. The guarantee needed is "the names are present", not "the prose is derived".
- **A content hash pin on each README.** Rejected: it goes red on every wording fix, which trains authors to move the pin instead of reading the failure. Name presence is the narrowest pin that catches the real drift — a renamed subcommand or a dropped entry point.
- **Per-folder `GLOSSARY.md` or `docs/adr/`.** Rejected already by ADR-0026: a service folder is not a bounded context, and splitting the vocabulary splits the repo's single context.

## Consequences

- **The four folder contracts gain an Interface section** — `credential-proxy` (#395), `afk-run` (#396), `herdr` (#397), `tui-run` (#398) — and only then does the guard land (#402). A guard that lands first sits red on `main` between tickets, and every ticket here merges.
- **Writing the section is a curation task with a mechanical floor.** The derived set bounds the list; the author still chooses the one line per entry point. The first four backfills are the cost, and they are paid because the audit's evidence is that the seam-only contract leaves the folder's own interface unnamed.
- **Sufficiency is a snapshot, not a property.** Name presence cannot state whether the one-line description is true. That is the deliberate ceiling: the pin catches renames and drops, review catches the rest.
- **The amendments land in the same commit as this ADR:** the status lines of ADR-0024, ADR-0027, ADR-0028, ADR-0029 and ADR-0030 record that ADR-0031 amends the four-section wording they carry (the four folder ADRs restate the shape, so all four point at the ruling that changes it); `docs/specs/service-relocation.md` step 5 requires five sections and states the Interface section's contents; `docs/architecture/domain-map.md`'s header rule says five and names this ADR; the GLOSSARY's *seam* and *service contract* entries carry the same correction plus one line defining the interface section.
- **No test changes here.** `test/servicefolder.test.mjs` still requires four headings in this commit; #402 extends `CONTRACT_SECTIONS` once the backfills exist.
