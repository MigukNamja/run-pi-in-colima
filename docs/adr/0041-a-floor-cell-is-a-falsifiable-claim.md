# ADR-0041: a floor cell is a falsifiable claim about this machine

**Status:** Accepted · 2026-11-09 · amends ADR-0034's pinned inventory with a floor vocabulary, and records the decline of the suite as a push gate · the inventory is [`docs/architecture/gates.md`](../architecture/gates.md), pinned by [`test/gatesmap.test.mjs`](../../test/gatesmap.test.mjs) · relates ADR-0033's floor ruling and ADR-0032's advisory ratchet

#496 found the one column the inventory's pin did not judge. The `suite` row of `docs/architecture/gates.md` said "a failed test blocks" while `.githooks/pre-push`'s `GATE_STEPS` carries `comments secrets complexity` — the suite runs only when a human types `npm run verify`, so a commit that breaks forty tests pushes cleanly, and the row's sentence was true only of `test.yml`, a workflow that cannot dispatch while hosted Actions is usage-blocked (ADR-0033). The floor column was free prose: a row could claim a hook floor that no hook implements and the suite stayed green. The same table carried two quieter falsehoods of the same class — `closure` and `main-red` ride workflows that cannot dispatch, so a red `main` had no local signal at all.

## Decision

1. **The floor column speaks a four-token vocabulary, and a cell may carry a pair when the floor differs by machine state.** **hook** — a `.githooks/` script runs the check and refuses the act; **human act** — `npm run verify`, opt-in, no hook carries it; **workflow only** — the only definition is a workflow that cannot dispatch today; **none** — nothing runs it. `health` is the pair case: **hook + none** — the pre-push ratchet refuses when repowise is installed and refuses nothing when it is absent; the advisory-when-missing state is carried by the **none** half, not left to the reader.
2. **A floor cell is a falsifiable claim about this machine, pinned against the wiring like the rest of the inventory.** The pin derives the hooks' actual invocations from the `.githooks/` files — the `GATE_STEPS` handed to `verify-local.sh --only`, plus a hook file invoking a row's executor directly (derived from the executor's flag arguments, which is how the ratchet runs, outside verify-local) — and fails a row claiming **hook** with no such backing, a row claiming **human act** while a hook invokes the step, and a row claiming **workflow only** without a tracked workflow. It fails both ways: `suite` joining `GATE_STEPS` fails the suite row until its cell says **hook**, and a step dropped from `GATE_STEPS` fails the row that still claims **hook**.
3. **The suite stays out of `.githooks/pre-push`, declined for now, and the decline is part of this ruling.** The suite is ~50 s here and ~60 s on a CI Mac, but two environment-derived red classes make it unfit as a blanket push refusal: #508 (an AFK worktree has no `node_modules`, so the suite is red before the agent touches anything) and #507 (host-provisioning reds, e.g. the Dockerfile freshness pins). Revisit after both land. Until then a red suite refuses `npm run verify`, and `test.yml` / `macos.yml` when they dispatch — nothing else.

## Why the suite is not the fourth blocking gate

ADR-0033 kept the multi-minute suite out of the hook on latency. #496's triage adds the sharper reason: a push gate must be environment-stable, and the suite is not — its reds track provisioning state, not the change under test. A gate that reds on a clean worktree trains the one reflex ADR-0033 exists to prevent, pushing around the gate. The decline holds until #507 and #508 land; it is a decision to re-litigate on evidence, not a permanent shape. A local `main-red` tripwire is likewise its own design and is not invented here — the inventory states the absence instead.

## Consequences

- **The floor column can no longer drift from the hooks.** Adding `suite` to `GATE_STEPS` without updating the row fails `test/gatesmap.test.mjs` with the row named; so does dropping a hook step while its row still claims **hook**. The doc's promise and the wiring are one assertion apart.
- **`workflows` is named honestly for the first time.** Its floor was "local mirror" — prose for the fact the vocabulary now states: a **human act**, no hook layer.
- **The tracker's blindness is stated where the table is read.** `closure` and `main-red` refuse nothing and can be triggered by nothing; the only local signal is a human running `npm run verify`.
- **The pair form is a precedent, not a loophole.** A cell may carry two tokens only when each is true of a machine state this repo actually runs in, and the pin judges every token in the cell.

## Considered options

- **Amend ADR-0034 instead of adding an ADR.** Rejected: the vocabulary is a new falsifiable claim about the table's least-pinned column, and the suite's decline is a fresh ruling ADR-0034's scope — the inventory's existence and the deferred `gates/` tree — does not carry. ADR-0034's status line points here.
- **Put the suite in `GATE_STEPS` and downgrade it to advisory on failure.** Rejected: an advisory suite in the hook is today's state with extra steps — nothing refuses — and it would advertise enforcement the machine cannot depend on (#507, #508).
- **Leave the floor cells free prose, checked by review.** Rejected: that is the exact gap #496 found — the one column the pin did not judge, claiming enforcement that was opt-in.
