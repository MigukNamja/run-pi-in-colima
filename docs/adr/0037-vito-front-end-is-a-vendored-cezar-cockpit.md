# ADR-0037: the Vito front-end is a vendored cezar cockpit — a snapshot Vito knowingly diverges from

**Status:** Accepted · 2026-11-08 · first landing of `vito/front-end/` (the table, per [`vito/STORY.md`](../../vito/STORY.md) §1) · amended 2026-11-09, #515: the three-edit rule is retired for the strangler posture — the manifest is the one ledger of deviations · the folder's contract is its [`README.md`](../../vito/front-end/README.md) · relates ADR-0016 (no comments in code), ADR-0033 (the local mirror is the floor), ADR-0036 (a fork by construction is acceptable when it is anchored and verified)

## Decision

The table starts from the cockpit of `open-mercato/cezar@49aa091141add2c48f62eb45210b245136fad9da`, vendored rather than re-derived: 60 routes, 300+ components and upstream's design guard on day one, against weeks of from-scratch work (`vito/STORY.md` §6.3). The original posture — "a snapshot we touch three times, each touch named in four ledgers" — did not survive contact with the strangler fig: the `:5173` cockpit fusion deliberately turns cezar's code into Vito's in small edits, and four hand-edited ledgers per edit is the friction that made #494 expensive. Amended, the posture is:

1. **Vito owns every deviation from here on.** The snapshot is a starting point we knowingly diverge from, one small conversion at a time — not a relic we guard at three touches.
2. **The manifest is the single ledger.** A deviation is one bookkeeping act, all inside `vendor-manifest.json` and nowhere else: `files[path].handEdit` with its reason, the file's `sha256` updated to the edited bytes, the path added to `transformPolicy.handEdits`, `handEditCount` bumped. `scripts/check-vendor.mjs` (run by `npm test`) enforces the ledger's structure instead of maintaining a second copy of it: an undeclared digest change fails, a file the manifest does not know fails, a deleted file leaves no provenance behind, a blank reason fails, a hand edit missing from the `handEdits` list fails, a listed path no entry declares fails, a count that disagrees with the entries fails. `NOTICE` names the standing, snapshot-level modifications and points per-file deviations at the manifest; the gate's success message derives its count.
3. **What the snapshot still owes:** an upstream re-import stays diffable (per-file upstream blob sha + local digest, the `transformPolicy.importer` recipe) and nothing lands undeclared (the digest gate runs inside `npm test`).
4. **The mechanical comment strip stays tool-run, not recorded** — re-running `comment-gate/src/nocomments.mjs fix` on pristine input reproduces it; the digest difference is the record (ADR-0016).
5. **Upstream's 370 test files are reference, not coverage.** None runs; the next snapshot update diffs against them. The coverage that runs is `test/`.
6. **New edits follow the comment rule (ADR-0016):** a hand edit adds no `//` and no non-JSDoc `/* */` line — the comment gate refuses the commit. New code takes JSDoc `/** … */` where a header is load-bearing, otherwise no comment.
7. **Licence and NOTICE duties stand:** `LICENSE.cezar` ships upstream's MIT licence; `NOTICE` names the standing modifications and every shipped asset's licence.
8. The stub, fixtures and owner-run UI smoke keep the folder README's contract; the vendored tree's typecheck/build/gitleaks appetite is unchanged (two scoped, path-pinned allowlists).

## Consequences

- A vendored file edited in place is detectable, not prevented — the digest gate catches it when it runs, which is every `npm test`.
- The importer recipe re-applies whatever hand edits the manifest declares at update time; the list grows as the strangler advances, and that is the intended shape, not drift.
- `npm run verify` proves the tree is clean, the types check, the bundle builds and the stub routes; that the cockpit renders is owner-run `ui-smoke` evidence in a PR body (ADR-0033).

The pre-#515 ADR carried the vendoring-vs-reimplementation debate, the fixture-capture narrative and the alternatives ledger; those live in `vito/STORY.md`, `scripts/capture-corpus.mjs` and the folder README, and are not repeated here.
