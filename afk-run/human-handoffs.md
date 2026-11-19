# Where the AFK runner hands work to a human

Audit for #871, no code change. The owner's stance: a human is needed only for what the agent cannot solve itself. `AFK_HUMAN_ONLY` (#867–#870) already opens the deliberate locks: image ownership (#868), image-side capability (#869) and untraceable shell (#870). This note classifies every remaining site.

**Human** = host facts, credentials, real decisions, the agent's own `blocked` conclusion. **Agent-solvable** = a circuit breaker or spent budget, not a missing human capability.

| # | Site | Trigger | Class | Why |
|---|---|---|---|---|
| 1 | `afkq/afkq-escalate.mjs` `swapLabels` | the session's own `blocked` conclusion | Human | the agent said it cannot proceed |
| 2 | `afkq/afkq-sweep.mjs` | two consecutive failed repairs on a merge-blocked bug | Agent-solvable | a retry budget, not a capability; a third attempt with the two failures as evidence can differ |
| 3 | `afkq/afkq-baselinerecord.mjs` | two consecutive baselines over the 5-minute target | Agent-solvable | a performance regression in the suite; an agent can profile and split it |
| 4 | `afkparkflow.mjs` `relabelParked`, `afkparkrelabel.mjs`, `afkparked.mjs` | `untraceable` (lock on) or `capability` strand parked | Human with the lock on, agent-solvable with it off | `untraceable` is waived with the lock off (#870); a `suite`/`shape`/`coverage` strand parked after the budget is spent is agent-solvable |
| 5 | `afksync.mjs` `mergeBlockedLabel`: `preflight` | the shared preflight refused (dirty tree, detached HEAD, stale lock) | Mostly human | host working-tree state; a stale `AUTO_MERGE` ref or lock is already self-cleared |
| 6 | `mergeBlockedLabel`: `plumbing` | git plumbing failed | Agent-solvable in part | most plumbing failures are retryable; one bounded retry before escalating |
| 7 | `mergeBlockedLabel`: `merge-environment` | the merge could not run in this environment | Human | host facts |
| 8 | `mergeBlockedLabel`: `unknown` | unclassified merge failure | Agent-solvable | the default arm hides a missing classification; an agent can read the stderr and add the kind |
| 9 | `mergeBlockedLabel`: `capability` (boundary, no named path) | the suite or whole-tree gate cannot run for a host tool gap | Human | an install on the host |
| 10 | host baseline `red-capability` | a host tool is missing | Human | host install |
| 11 | host baseline `unknown` | no verdict, killed or crashed twice | Agent-solvable | treated as red and the night stops; a diagnosis session could classify it |
| 12 | `afkepilogue.mjs` | the run ended with a refused landing | Follows its kind | no new decision; it inherits rows 4–9 |
| 13 | `scopenotice.mjs` | the pre-night landing notice | Follows #870 | silent with the lock off |
| 14 | `human-only-paths.json` gate with the lock on | an image path edit | Human | deliberate lock (#868) |

## Proposed follow-ups, one per agent-solvable row

- Row 2: a third repair attempt on a merge-blocked bug that carries both prior failures as evidence, before relabeling.
- Row 3: a baseline-overrun repair session instead of a `ready-for-human` issue.
- Row 4: lift the budget cap for parked `suite`/`shape`/`coverage` strands once a repair session has new evidence.
- Row 6: one bounded retry on `plumbing` before it escalates.
- Row 8: classify `unknown` merge failures, and give the residue a diagnosis session.
- Row 11: a diagnosis session for a host baseline `unknown`.

A human decides which of these are wanted; the ticket is labelled `needs-triage`.
