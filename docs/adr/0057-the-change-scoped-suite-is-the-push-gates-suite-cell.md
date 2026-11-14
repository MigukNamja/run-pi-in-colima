# ADR-0057: the change-scoped suite is the push gate's suite cell, promoted on the measured host

**Status:** Accepted · 2026-11-14 · issue #643 · amends ADR-0041 (whose decline of the suite as a push gate is lifted here, on the measured host, for the change-scoped command) · relates ADR-0033 (the local mirror is the floor), ADR-0041 (the floor vocabulary that keeps this ruling falsifiable), ADR-0042 (the AFK boundary's whole-tree gate keeps its 600 s bound), #644 (the blocked implementation ticket that owns every wiring change this ruling describes)

ADR-0041 declined the suite as a push gate on two environment-derived red classes (#508 — a fresh worktree has no `node_modules`, so the suite is red before the agent touches anything — and #507 — host-provisioning reds) and on latency ("~50 s here"), and set its own revisit condition: re-litigate on evidence once both land. The ticket asked this session to re-litigate with exactly that evidence: a pre-registered four-diff, three-run measurement of the change-scoped suite command the hook would carry (`VERIFY_BASE=<base> bash .github/scripts/verify-local.sh --strict --only suite`), a whole-tree comparison, and a fresh-worktree stability clause — all on one host (Linux aarch64, 6 CPUs, node v22.23.3, bash 5.2.15; **macOS: not measured**). Nothing here wires anything: the hook, `GATE_STEPS` and the gates table belong to #644.

## What the numbers say

Wall clock, seconds, three consecutive runs per diff, each run the hook's own command against the diff's own tree (logs and TAP in the ticket comment):

| diff (head, base) | the plan's selection | runs (s) | exit | TAP |
| --- | --- | --- | --- | --- |
| D1 docs-only (`6eb5bd0`, `05da109`) | none — contract group only | 2.66 / 2.66 / 2.68 | 0, 0, 0 | contract 141 pass |
| D2 one domain (`38665e4`, `ff75313`) | comment-gate + contract | 6.85 / 6.68 / 6.47 | 0, 0, 0 | comment-gate 117 + contract 134 |
| D3 service contract (`c84bb0f` #590, `b63c01b`) | herdr + host (consumer closure) + contract | 32.34 / 32.22 / 32.09 | 0, 0, 0 | host 1352 (1351 pass, 1 by-design opt-in skip), herdr 104, contract 135 |
| D4 harness (`a7302ac` #593, `0e8e7aa`) — fallback population, `--all` | all ten domains + contract | 70.52 / 70.83 / 70.83 | 1, 1, 1 | host 1337 (1334 pass, 2 fail); vito/front-end FAIL ×3 (unprovisioned); eight other stanzas green |
| whole tree (`7ef24ed`, `CI=true npm run verify -- --all`) | — | 102.83 | 0 | 7 steps: 7 passed, 0 failed, 0 skipped |
| D2 in a fresh worktree (deps step green at 4.21 s first) | comment-gate + contract | 5.48 / 5.44 / 5.49 | 0, 0, 0 | same as D2 |

Against the pre-registered thresholds: the scoped population's worst run is **32.34 s against the 120 s bound**, all nine runs exit 0 with green verdicts and nonzero TAP; the fallback population's worst run is **70.83 s against the 600 s bound**; D2 is green three times in a throwaway worktree whose only provisioning is the deps step's own work (4.21 s, front-end install included); the whole tree runs green in **102.83 s**. ADR-0041's latency objection priced the suite at "~50 s here" for the whole tree as it stood then; the change-scoped command prices the push gate at 2.7–32.3 s for every diff class measured, and the whole-tree fallback at 70.8–102.8 s — under the 600 s bound the AFK boundary already pays on every landing (`afk-run/src/afksync.mjs:128-134`).

The D4 head is red for reasons the measurement did not cause and the scoping cannot influence — a bundle with two distinct roots, recorded because the decision must not rest on an unexplained red:

1. **The tree's own floor test was ahead of its own AGENTS.md.** `test/promptbudget.test.mjs:170,179` at `a7302ac` pins the handoff-budget phrase "≤4 steps, ~3 minutes of human time"; `AGENTS.md` at that tree carries no handoff-budget line at all. The repair (`739d318`, "AGENTS.md re-represents the handoff budget") and the re-word (`032f631`) both landed later in the branch sequence; at the tip the suite is green. Host-independent — this tree is red on any machine.
2. **`vito/front-end/node_modules` is absent** in the host tree, and `a7302ac`'s manifest still names the require in the `{path, hint}` form that fails a domain whose dependency is not on disk under `--strict`. The branch has since replaced that form with the served lockfile-sha mechanism; at the tip the require is satisfied by provisioning (the fresh-worktree clause provisions the front-end in 4.21 s and runs green). Environment-provisioning red — the exact class ADR-0041 named as #508/#507, since solved by machinery the branch now carries.

The advisor trigger this methodology sets on multi-root evidence bundles fired here; the advisor surface is not dispatchable from the measuring session, so the bundle was resolved on evidence instead of deferral: both roots are independent of the change-scoped selector (the same tree is red under any run mode), both carry named repairs later on the branch, and neither touches the mechanism under decision.

## Decision

1. **Promotion, effective from the wiring commit, not from this ADR.** The pre-push suite cell may carry the change-scoped command — `VERIFY_BASE=<base> bash .github/scripts/verify-local.sh --strict --only suite` — with `--strict` non-negotiable. Until #644's wiring commit exists, nothing about the hooks changes and the suite row's floor cell stays what it is; this ruling amends ADR-0041's decline in writing and on evidence, and the wiring commit is the act that makes it true on the machine.
2. **The fallback is the existing `--all`, not new machinery.** A diff the scoping cannot trust — an untrusted or missing base ref, a plan refusal, or a caller's explicit choice — runs `bash .github/scripts/verify-local.sh --strict --all`, measured here at 70.8–102.8 s, inside the 600 s bound `AFK_TEST_TIMEOUT_SECS` already enforces for the landing gate. The fallback's green verdict at the pinned D4 head was unmeetable for the two named roots; the pre-registered whole-tree comparison at the tip supplies it: seven steps, zero failures.
3. **Hook honesty travels with the wiring.** ADR-0041's decision 2 already makes the floor column falsifiable: the commit that adds the suite to `GATE_STEPS` must flip the suite row's cell to **hook** in the same commit or `test/gatesmap.test.mjs` fails it, and this ruling's promotion becomes a claim about the machine only at that moment. This ADR deliberately changes neither `docs/architecture/gates.md` nor `.githooks/`.
4. **Accepted residual, stated in the words that bound it.** The decision is **host-scoped**: Linux aarch64, 6 CPUs, node v22.23.3, bash 5.2.15 — macOS not measured, and ADR-0033's divergence sentence stands until a Mac runs the same command. The nested-`VERIFY_LOG` leakage observed during measurement (`test/verifylocal.test.mjs` spreads `process.env` into its fixture runs, so a nested verify-local appends its stanzas to the outer run's log) is recorded as a hygiene finding for a follow-up ticket; it neither changed any verdict nor belongs to the gate.
5. **The advisory alternative is rejected.** A scoped suite that reports but does not refuse keeps ADR-0033's disease — a push that breaks tests, printed as an excuse. The measurement removes the latency excuse ADR-0033 and ADR-0041 worked under: the worst scoped class measured is 32.34 s, under half of ADR-0041's whole-tree "~50 s" objection. Block-grade enforcement is affordable, so advisory is refused.

## Consequences

- **#644 is unblocked in writing.** Its implementation ticket may now wire the scoped command into `.githooks/pre-push`, flip the gates row, and let the gatesmap pin hold it there — every wire it adds is already specified by this ruling.
- **The push gate's suite is no longer a fixed cost.** Diffs like D1 pay 2.7 s; the contract-edit class pays 32 s because consumer closure pulls the host domain in; the fallback pays the whole tree. The cost varies with the diff, and the bound that matters (600 s) sits on the fallback, not on the average push.
- **ADR-0041's revisit condition is discharged on this host only.** Its red-class reasoning stays true wherever the served-lockfile provisioning has not reached: a fresh clone on a machine without the provisioning still reds, and this ruling does not move that floor — it moves the suite cell, for this host, with the evidence on the record.
- **The measurement is reproducible.** Four pinned diffs, three runs each, TAP logs quoted per run in the ticket comment; the re-pick of D3 (the originally pinned head predates the selector's own tree, found before any wall clock ran) is recorded there with the same care.

## Considered options

- **Decline again and keep waiting.** Rejected: the pre-registered threshold the ticket fixed was met with margins (32.34 of 120 s; 102.83 of 600 s), the fresh-worktree clause passed, and ADR-0041 itself bound the decline to exactly this evidence arriving — declining again would convert a falsifiable ruling into an unfalsifiable one.
- **Promote the whole-tree suite to every push.** Rejected: it spends 102.83 s of every push to catch what 2.7–32.3 s already catches for the measured diff classes, and it re-creates the latency reflex ADR-0033 exists to prevent. The fallback keeps the whole tree one flag away.
- **Advisory scoped suite.** Rejected — see decision 5.
