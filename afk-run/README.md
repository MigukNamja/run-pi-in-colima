# afk-run

The AFK runner's host-side loop: what one `bin/afk.sh` invocation does between the launch gates and the host branch. This folder holds the loop's tracked sources in `src/` and suites in `test/`; provisioned repos receive the sources rendered at `.sandcastle/` (`main.mts` imports `./afkqueue.mjs`, `./afklock.mjs`, `./afksync.mjs` from beside itself) — ADR-0027, ADR-0028.

## What crosses the seam

- **Sandbox → host tree**: the session's commits land on `afk/staging` inside the run's worktree, which is the rw bind mount of the host main tree. The sync that brings them to the host branch runs host-side, after the session.
- **Host → tracker**, through `gh`: the pick (`pickNext`), the outbox post, close-on-merge closure, and the merge-blocked bug. The sandbox never reads or writes the tracker; the ticket body, labels and comments arrive inside the generated prompt, and `/home/agent/outbox/<n>.md` is the agent's only outbound channel (#356).
- **`GH_TOKEN`**: captured by `main.mts` from the store's forwards before the runner's env delete (ADR-0002) and passed to `runQueue` as a parameter — it rides only the spawned `gh` process's env object, never `process.env`, never the prompt, never the sandbox.
- **Runner → sync engine**: `afksync.mjs` runs the shared preflight (`bin/lib/afksync.sh --preflight`) and drives git in the host tree; refusal text is relayed from the launcher's own definitions, not re-derived.

## Invariants

- One ticket per session; an invocation is bounded by `AFK_MAX_TICKETS` (default 10, 0 = unlimited, a junk value falls back).
- A session that lands nothing is a SKIP — no sync, no close, no re-pick. An empty or all-skipped queue is a natural end (exit 0), never a spin; a pick failure is fatal, because queue state is unknowable.
- The sync never stashes, resets, rebases or force-pushes; `afk/staging` is host-local and never reaches origin, and `branch -d` runs only after the merge landed (#162's ordering).
- A non-ff is classified, never forced: the gated reconcile merge's four gates fail closed, a true conflict becomes the absorb protocol, and a still-refused boundary files or updates the merge-blocked bug labeled by cause (ADR-0014).
- The single-flight lock is a directory taken atomically, with an mtime heartbeat; liveness is never inferred from the holder pid, and both takeover and release are one atomic rename.
- `afkqueue.mjs` imports `afksync.mjs` by relative path — the boundary moved inside the loop (#260), so `runQueue` calls `endOfRunSync` per ticket.
- The tracked `.sandcastle/afkqueue.mjs`, `.sandcastle/afksync.mjs` and `.sandcastle/afklock.mjs` are rendered copies of this folder: edit here and re-provision (`bin/init-repo.sh`); `test/servicefolder.test.mjs` refuses drift byte-for-byte.

## Error modes

- Pick failure → fatal invocation, non-zero exit (queue state is unknowable).
- Preflight refusal (dirty tracked host tree, mid-merge, locked, detached) → the named repair relayed verbatim; the runner never stashes, aborts or resets on its own.
- Non-ff boundary → gated reconcile merge; a true conflict → the absorb session; a still-refused boundary → the merge-blocked bug, deduped by stranded tip and labeled by cause.
- Failed outbox post → the file is kept and the failure warned, so the evidence survives to the next pick.
- Second concurrent AFK run → the lock refuses, naming the holder and the age; a stale lock is recovered by takeover after ≥5× the heartbeat interval, leaving a stale-note.
- Suite-gate timeout → a refusal, never a silent skip; the bound is never raised to wave the gate.

## Index

- **ADRs**: 0002 (env single source, token capture order), 0003 (pruned stock posture), 0014 (gated non-ff reconcile merge), 0023 (the doctor that answers "will it fire"), 0027 (this folder), 0028 (`src/` + `test/`).
- **Map**: `docs/architecture/domain-map.md` seam 2 (Mac host → AFK sandbox container) — the seam's contract of record; this README carries the runner-side detail.
- **Tests**: `test/afkqueue.test.mjs` (pick, boundary, closure, outbox, merge-blocked bugs), `test/afksyncrunner.test.mjs` (end-of-run sync and the four reconcile gates), `test/afklock.test.mjs` (the single-flight lock); guards `test/servicefolder.test.mjs` and `test/testglob.test.mjs`; consumers `test/afkslice.test.mjs` (wiring ↔ module lockstep), `test/afkdoctor.test.mjs`, `test/regenerationparity.test.mjs`, `test/e2esmoke.test.mjs`.
- **Code, other side of the seam**: launcher `bin/afk.sh`, wiring `.sandcastle/main.mts` (vendored stock runner, parameterized at provision — it deliberately stays in the scaffold tree), shared engine and preflight `bin/lib/afksync.sh`, doctor `bin/afk-doctor.sh`; container `bin/lib/tpl/Dockerfile.afk.tpl` + `bin/lib/tpl/entrypoint.sh.tpl`.
