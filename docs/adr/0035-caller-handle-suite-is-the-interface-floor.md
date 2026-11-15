# ADR-0035: the entry points a caller destructures carry a behavioural suite, not only a name pin

**Status:** Accepted · 2026-11-08 · #421, follow-up to the #393 re-validation of the service folders · amends ADR-0031's "review catches the rest" ceiling for seven caller handles · the suite is [`herdr/test/callerhandles.test.mjs`](../../herdr/test/callerhandles.test.mjs), swept by the `herdr/test/*.test.mjs` glob (#681 moved it beside the sources it pins) · relates ADR-0031 (the `Interface` section), ADR-0034 (the enforcement inventory — this is an npm-test suite, not a gate)

## Context

#393's re-validation of the four landed service folders measured what ADR-0031's ceiling costs: 12 critical behaviour errors, every one of them passing every guard the repo had at the time — the name-presence pin (#402) included. All the guards derive names one-directionally, from source to prose: module files, imported symbols, CLI subcommands, usage-line flags, error-frame codes, refusal kinds, host-tree rows. None can see the four failure classes the re-validation found:

- **Return shapes.** A builder documented as returning a docker argv that returns `["sh","-c",<script>]`; a mapping documented as `{hostPath, containerPath}` that returns a distinct `{ok:false, reason}` on refusal; a handle member documented as a state reporter that is an engage trigger.
- **Refusal semantics.** Whether a declined start resolves `undefined` or throws; whether a refusal is a distinct shape or a partial success.
- **Exit-code and summary mappings.** A summary line's exact prefix and stop token; which codes mean what to the caller.
- **Which mechanism owns a behaviour** and **default arithmetic** — where these ride on a handle's contract (an ordering guarantee, a budget constant), the owning folder suites already pin them; where they only ride on prose, nothing did.

The sharpest evidence: two CLIs answered — healthy, migrated — and both were wrong in a way no name check can see.

## Decision

**One behavioural suite, [`herdr/test/callerhandles.test.mjs`](../../herdr/test/callerhandles.test.mjs), over the public entry points a caller actually destructures — and the seven are the entire scope.** The suite imports each folder's source and calls the handle, pinning the shape and semantics its consumers depend on, success and refusal alike:

| Handle | Folder | Pinned |
| --- | --- | --- |
| `startHerdrBroker` | `herdr/` | the resolved handle's eight keys (`port`, `addr`, `token`, `pause`, `resume`, `isListening`, `rebind`, `stop`), the live reads, the `undefined` decline with its `FAIL CLOSED` log line |
| `startHerdrLadder` | `herdr/` | exactly `{tier, engageFallback, stop}`, all functions; `tier()` the zero-arg reader; `engageFallback` returns nothing and mutates the tier — a trigger, never a reporter; no broker means fallback from t0 and a no-op engage; `stop` releases both sources |
| `sessionPaths` | `herdr/` | `{ok:true, hostPath, containerPath}` vs the distinct `{ok:false, reason}` refusal — never a throw |
| `buildResumeArgv` | `herdr/` | `{ok:true, argv, bytes}` with argv exactly the three-element `["sh","-c",<script>]` wrapper — never a docker argv; `bytes` the script's length; the builder's own output passes `resumeArgvRejection`; refusals as a distinct shape |
| `runQueue` | `afk-run/` | the resolved `{exitCode, summary, stopReason}`, the four counters (`landed`, `skipped`, `absorbed`, `failed`), the summary line's exact prefix and stop token |
| `endOfRunSync` | `afk-run/` | the three-outcome discriminant (`synced` / `refused` / `nothing-to-sync`), each outcome's key set, `via`, delete-only-after-merge, the `onLanded` hook's exact argument shape |
| `planEnv` | `credential-proxy/` | `{forwarded, toDelete, undeclared}` with delete-before-fill ordering (even forwarded, even excluded names are deleted first); refusals through `ProxyConfigError` before any plan exists |

The seven are the entire scope by ADR-0031's own mechanical rule: each is imported from outside its folder (or its resolved value is what the provisioned wiring destructures), so each is a contract; helpers inside the folder are not. A shape change or a semantic flip in any of the seven now fails the suite, and the same commit must confront the `Interface` section that documents it.

## Options considered and rejected

- **A derived shape regex over the READMEs.** Rejected: a return shape is not something a regex can read out of prose, and deriving the source's own shape is a type-system job this repo has no build step for — the same reasoning that rejected the export-completeness guard in ADR-0031. The derivable surface (names) is already covered by #402's guard.
- **An audit ritual** — re-run the read-the-README-then-the-source diff per folder before declaring work done. Rejected as the mechanism: a cadence is not a carrier. It catches nothing between audits, costs a session each time, and decays exactly when the pressure to land arrives; the #393 audit itself found 12 criticals in one pass and nothing would have found the thirteenth. Kept as a human practice for the prose outside the seven handles' shapes.
- **A general README-vs-code truth checker.** Rejected: it is the derived regex again with a wider blast radius, and it would have to parse English claims (a cap "counts repairs but not absorbs") that no checker can decide.

## Consequences

- **The suite is the behavioural floor for the seven handles only.** Prose outside their shapes — default arithmetic in narration, which mechanism owns a behaviour, gating conditions — stays review-caught; ADR-0031's ceiling stands everywhere the suite does not reach. Widening the suite is a deliberate, ticketed act that must name the handle and its consumer.
- **The suite imports the folder sources, not the rendered `.sandcastle` copies** — those are byte-pinned by `test/servicefolder.test.mjs`, so the folder source is the single authority.
- **When a pinned shape changes deliberately, the `Interface` section, the GLOSSARY vocabulary and this suite change in the same commit.** The suite failing is the signal to read the prose, never to weaken an assertion.
- **Ownership stays per folder.** Each pinned cell is the owning folder suites' sibling, not a replacement: the deep behaviours remain in `herdr/test/`, `afk-run/test/`, `credential-proxy/test/`; this suite holds only what a caller destructures, at the cross-folder level the per-folder suites cannot see.
