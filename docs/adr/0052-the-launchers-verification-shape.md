# ADR-0052: the launcher's verification shape — both ends run the landing form, the container probe speaks verdicts, and the boundary rebases before it reconciles

**Status:** Accepted · 2026-11-12 · part of #596 (the overnight-run verification epic; design ticket #598) · amends ADR-0014 §1 (rebase joins as the boundary's third landing path; stash/reset/force-merge stay forbidden), ADR-0043's rung 3 (its two executors are named `system-min` and `system-full` — no rung is added, removed or reordered, and rung 4 keeps its name) and ADR-0049 row 8 (the image build is a second writer, scoped to the container's own `vito/front-end/node_modules`; the esbuild resolution mechanism is untouched) · extends ADR-0045 (the whole-tree gate this shape reuses) and ADR-0047 (the did-not-run ruling the waiver mechanism honors) · relates ADR-0042 (the shape gate's once-per-landing placement), ADR-0044 (the launcher floor this shape exercises) and ADR-0046 (the deep gate, unchanged) · the design of record is [`docs/architecture/afk-invocation-verification.md`](../architecture/afk-invocation-verification.md)

## Context

The verification design for an overnight run was argued in one grilling session and existed nowhere
else — eleven rounds of settled decisions survived only in a transcript no later session can open,
and the decisions that look arbitrary (a computed floor, container-only waivers,
rebase-before-reconcile) are exactly the ones that were argued (#598). The asymmetry the design
answers is real in the wiring: the landing end refuses everything (ADR-0042's shape gate,
ADR-0045's whole-tree gate, ADR-0046's deep gate), while the launch end proves only the host —
docker, the credential store, the image build and its smoke battery — and then starts sessions
into an environment nothing has verified. An overnight run's cheapest failure is its first
minutes; today that failure is discovered by session one or at dawn, when the boundary refuses the
batch. And when main moves mid-run, the boundary's only landing path for the routine clean
divergence is a merge commit — the gated reconcile merge — where a linear fast-forward would do.

## Decision

1. **Both ends of an invocation run the landing form.** The launch end's container probe (P1) and
   the landing end's whole-tree gate (P3) run the same executor — `CI=true npm run verify --
   --all --strict`, the landing battery whose `deps` step is the one provisioning definition — and
   every verdict carries the **platform qualifier**: `@host` (the launcher host) or `@container`
   (the AFK sandbox), written `green@container`. No verdict transfers across the qualifier: the
   same commands on a different runtime are a different check (the GNU-vs-BSD divergence
   ADR-0033's macOS job exists for), so the probe's green is launch evidence about the container
   and the boundary's green is landing evidence about the host, and neither substitutes for the
   other. The full P0→P4 picture — launch preflight (P0), container probe (P1), session
   verification (P2), landing-candidate test (P3), the landing (P4) — is
   [the design note](../architecture/afk-invocation-verification.md).
2. **The rung-3 vocabulary is named (ADR-0043 amended).** Rung 3 keeps its two executors and gains
   their names: **`system-min`** — `npm test`, the whole tree's offline suite, nothing else, the
   cheapest whole-tree claim (the form a residual repair proves), never a landing's evidence on
   its own; and **`system-full`** — `CI=true npm run verify -- --all --strict`, the landing form.
   No rung is added, removed or reordered, and rung 4 keeps its existing name.
3. **The container probe answers in four verdicts.** `green` (every step passed, no waiver
   consumed), `green-modulo-waivers` (every step passed except unexpired-waiver-excused steps; the
   verdict names the waivers it consumed), `red` (a step failed that no unexpired waiver excuses —
   the invocation ends before the first session), and `unknown` (the probe could not produce a
   verdict — a timeout, a crash, a lost capture; never read as a pass). An `unknown` gets **one
   retry**; a second `unknown` is `red`.
4. **Waivers are container-only, and the probe's floor is computed.** A waiver excuses one named
   step of the container probe and carries reason + ticket + expiry (an expired waiver is not a
   waiver). The host's landing gates never read a waiver — ADR-0047's ruling stands at the only
   gate with no human reading it. The probe's pass floor is the executor's own step set minus the
   unexpired-waiver-excused steps, computed at probe time — never a hardcoded list, which would
   drift the moment the mirror's step set changes and green an environment the boundary refuses.
5. **P3 tests the landing candidate** — the tree that would publish: the staging tip when the
   boundary can fast-forward, the rebased tree on the rebase path, the materialized merged tree on
   the reconcile path (ADR-0045's publishable head, extended by the rebase path; the re-probe rule
   for base movement is unchanged).
6. **The boundary rebases first, and falls back to the gated reconcile merge (ADR-0014 §1
   amended).** When main has moved, the boundary first attempts ONE gated rebase: rebase
   `afk/staging` onto the frozen main tip in a throwaway worktree under `tmp/` (the host tree
   untouched), test the rebased tree detached with the whole-tree gate, move the branch only on
   green, then fast-forward main to the moved branch. One attempt: a conflicting rebase is not
   retried and nothing is resolved in it — the boundary falls back to the gated reconcile merge,
   whose four gates own the conflict case exactly as before. The staging branch is host-local and
   never reaches origin, so re-branching it orphans nothing; it moves only after the rebased tree
   passed, so main never moves for an unverified tree. Stashing, resetting and force-merging stay
   forbidden.
7. **The image build is a second writer to `node_modules`, scoped to the container's own copy
   (ADR-0049 row 8 amended).** The AFK image bakes the front-end's dependency tree into the image's
   own `vito/front-end/node_modules`, so the container's landing battery does not depend on
   provisioning it at run time. The row's invariant — one writer of the shared tree, and it is the
   host — is untouched, and so is the esbuild resolution mechanism (#564's
   `ESBUILD_BINARY_PATH`/version-keyed cache design stands).

## Consequences

- **An overnight run's cheapest failure moves to its first minutes.** A broken sandbox ends the
  invocation at the probe instead of stranding a night of work behind a dawn refusal — and the
  probe's captured output is the evidence.
- **The probe's green is not a landing green, by construction.** The platform qualifier and the
  waiver asymmetry (container-only) keep the ends honest; the boundary's gates are unchanged in
  strength, and nothing in this shape relaxes ADR-0047's did-not-run ruling anywhere.
- **A moved-main landing stays one whole-tree gate run.** The rebased candidate is tested once in
  the same registry entry the reconcile path uses; the routine clean divergence now lands linearly
  instead of stacking a merge commit on main per moved-base landing.
- **§1's forbidden list narrows by one word and gains a sanctioned form.** Rebase is allowed only
  as the gated, throwaway-worktree, test-before-move, one-attempt path — never in the host tree,
  never as an auto-repair, and never for main's own history.
- **No gates inventory rows land with this ticket.** ADR-0034 pins a gate row to its wiring, so
  the probe's and the rebase path's rows arrive with the tickets that write the code; this ticket
  is the design.
- **The vocabulary is pinned where the repo pins vocabulary.** `test/glossarystructure.test.mjs`
  gains `system-min` and `system-full` in the same change that names them.

## Considered options

- **The probe runs `system-min` (the suite alone).** Rejected: the probe's job is to predict the
  landing verdict with the same executor; a suite-only probe would green an environment whose
  mirror steps the boundary will refuse, and the waiver mechanism — which only makes sense against
  the full step set — would have nothing to excuse.
- **A hardcoded container floor ("these steps must pass in the sandbox").** Rejected: the mirror's
  step set is pinned to its wiring (ADR-0034) and changes; a hand-maintained floor goes stale in
  exactly the change that matters, and the stale direction is the dangerous one — the launch end
  greens what the landing end refuses.
- **Waivers read by the landing gate.** Rejected outright: it would sanction a skip at the one
  gate no human reads (ADR-0047) and would make the container's green transferable to the host —
  the exact confusion the platform qualifier exists to prevent.
- **Retry `unknown` on a ladder (or until it resolves).** Rejected: a retry ladder hides a
  systemic red and burns the budget the probe protects; one bounded retry is the flake/breakage
  separation, and an environment that cannot answer twice will not answer for the sessions.
- **Skip the probe; let session one or the boundary find breakage.** Rejected on cost asymmetry:
  minutes at the launch end versus a night of doomed sessions or a stranded batch at the boundary.
- **Rebase main onto the staging branch (the reverse).** Rejected outright: it rewrites main's
  published history — the one thing the sync exists never to do. The sanctioned rebase moves only
  the host-local staging branch, after the rebased tree passed.
- **Merge main INTO `afk/staging` as the routine moved-base path.** Rejected: that is the
  absorb/repair residual's job after a refusal (ADR-0014 §1), not the routine landing; as the
  routine path it stacks a merge commit on main per moved-base landing and doubles the diff the
  landing candidate carries.

## Verification

This ticket lands the design only — no wiring changes (`bin/afk.sh`, `afk-run/src/afksync.mjs`,
`domains.json` and the image are untouched), so nothing new refuses anything yet. What is pinned
now: the vocabulary (`test/glossarystructure.test.mjs` holds the frozen term list that gained
`system-min` and `system-full`), and the three amendments' consistency with the ADRs they amend
(this file; ADR-0014 §1; ADR-0043's rung 3; ADR-0049 row 8). What the epic's implementing tickets
pin, each in the change that adds its wiring per ADR-0043's ordering constraint: the probe's
verdict machinery, its retry and its computed floor in the launcher-side suites; the waiver
file's shape and expiry handling beside it; the rebase path in `afk-run/test/afksyncrunner.test.mjs`
(one attempt, branch-moves-only-on-green, reconcile fallback, stash/reset/force-merge still
refused); and the gates.md rows for the probe and the rebase path with their registry entries, per
ADR-0034.
