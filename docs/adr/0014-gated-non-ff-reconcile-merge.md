# ADR-0014: The boundary's non-ff refusal becomes a gated reconcile merge

**Status:** Accepted · 2026-11-01 · resolves issue #267 (the end-of-run sync strands every commit on `afk/staging` whenever main moves during the run — `--ff-only` refuses even a clean, conflict-free merge) · amends the **end-of-run sync** contract from #188 (the refusal vocabulary) and the **AFK queue loop**'s absorb protocol from #260 · amended 2026-11-12, #598: §1 gains the gated rebase as the boundary's third landing path — rebase-first, one attempt, the reconcile merge as the fallback (ADR-0052).

## Context

The #188 boundary sync runs `git merge --ff-only afk/staging` and refuses anything else. When main moved during the run — the ROUTINE case once the queue loop (#260) made runs frequent and human pushes landed between them — the refusal stranded every commit on the staging branch: a human reconcile (`git merge --no-ff afk/staging`), then a repair session, then the next boundary. Issue #267's operator directive (appended to the ticket) rules that an automated end-of-run sync of a clean non-ff must not wait for a human — it must complete a reconcile merge itself, with the merged tree verified before it lands, and every refusal path labeled, tracked and swept.

The human precedent (d4a9549, e31812e) is the shape: `git merge --no-ff afk/staging` with a subject `Reconcile afk/staging into main: #<n> <what changed>…`. The GLOSSARY.md overlap in the e31812e reconcile was disjoint-entry-only; the suite stayed green; the merge landed cleanly. The directive requires the automated path to reproduce that verification itself.

## Decision

On the non-ff classification, the boundary (`.sandcastle/afksync.mjs`) runs a **gated reconcile merge** — four gates in order, failing closed at each:

1. **Capability probe.** `git merge-tree --write-tree` needs git ≥ 2.38. An older git degrades to the plain refusal naming the missing capability — never a confusing plumbing error mid-merge.
2. **Read-only pre-check.** `git merge-tree --write-tree HEAD afk/staging` computes the merged tree WITHOUT touching any ref: exit 0 → the exact tree oid of the merge result; exit 1 → a true conflict (refuse; the absorb/repair session takes over); >1 → a plumbing error (refuse; git's output is the diagnosis).
3. **Suite gate on the merged tree.** The merged tree must pass the test suite BEFORE landing. The tree is materialized as a throwaway probe merge commit (`git commit-tree` — object-store plumbing only: no ref update, no reset, no checkout of the host tree) and checked out in a temp worktree under `tmp/` (gitignored, host-only, removed in a `finally`). Dependencies install, then `npm test` runs under a hard bound — `AFK_TEST_TIMEOUT_SECS` (default 600s); the child runs detached in its own process group so a wedged suite is killed WHOLE, and its partial output is captured into the refusal. Timing out is a refusal, never a silent skip.
4. **The real merge, hooks active.** Only then `git merge --no-ff` with the reconcile-style subject, hooks and the pre-merge-commit gitleaks gate fully active — never `--no-verify`. A refusal AFTER MERGE_HEAD exists (a gate failure) is aborted; a refusal BEFORE it exists (untracked collision, lock) leaves the tree unchanged. Either way the staging branch and the host branch's original tip survive intact.

The success flows the ONE synced path: the closure hook fires exactly once, the staging branch is deleted only after the merge landed (#162's ordering), and the log line says "landed via a gated non-ff reconcile merge" — never "fast-forwarded".

### §1 — The sync never stashes, resets, or force-merges; rebase is the third landing path

The gate ladder touches only: the object store (commit-tree), a throwaway worktree under `tmp/`, and the final merge. Main's history is never rewritten, nothing is force-pushed, and every refusal cell leaves the tree exactly as the preflight found it. Residual repairs stay where they were: merge main INTO the staging branch, or rebase the staging branch onto main (#267's directive 5 — the branch is host-local and never reaches origin, so a rebase orphans nothing), worked by a repair session.

**The amendment (#598, ADR-0052).** Rebase joins — not as a repair but as the boundary's third landing path, beside the fast-forward and the gated reconcile merge. When main has moved, the boundary first attempts ONE gated rebase: rebase `afk/staging` onto the frozen main tip in a throwaway worktree under `tmp/` (the host tree untouched), test the rebased tree detached with the whole-tree gate (ADR-0045's executor over ADR-0052's landing candidate), move the branch only on green, then fast-forward main to the moved branch. One attempt: a conflicting rebase is not retried and nothing is resolved in it — the boundary falls back to the gated reconcile merge above, whose four gates own the conflict case exactly as before. The staging branch is host-local and never reaches origin, so re-branching it orphans nothing; it moves only after the rebased tree passed, so main never moves for an unverified tree. Stashing, resetting and force-merging stay forbidden; the rebase path touches the same surfaces the reconcile does — the object store, a throwaway worktree, the branch ref after green — and never the host tree's worktree, index or refs before the verdict.

### §2 — Refusals are labeled, tracked, deduped, swept

A final-boundary refusal is filed at EVERY exit path as the ONE open **merge-blocked bug**: labeled by cause (`ready-for-agent` for conflict/suite/hook — agent-actionable; `ready-for-human` for preflight/environmental/lock/old-git — an agent ticket whose only repair is "commit the human's edits" would invite exactly the host-tree intrusion AGENTS.md forbids), deduped by an HTML-comment marker (`<!-- afk:merge-blocked tip=<sha> -->`) rather than the machine-local refusal record, updated on re-refusal, and closed by the launcher's sweep (startup + every exit) when the recorded tip becomes an ancestor of the host branch — or, rebase-safe, when staging is gone/empty and every recorded `#<n>:` ref is closed (rewritten tips are never ancestors; patch-equivalence is proven by the refs). Two consecutive failed repair attempts relabel the bug `ready-for-human` with a self-contained runbook — it must not sit silently ready-for-agent forever.

### §3 — Agent-session budgets absorb the residual

The queue loop spends at most one **absorb** attempt (a conflicting non-ff after a ticket session) and one **repair** attempt (a suite/hook refusal, or a pre-existing agent-actionable bug when the queue drains) per invocation. A clean non-ff costs ZERO agent sessions — the boundary itself reconcile-merges at the next boundary, and a stranded startup tries the boundary's sync BEFORE scheduling any session. Environmental causes schedule no agent session at all; the exit hook files the bug labeled `ready-for-human` and the invocation stops non-zero.

## Consequences

- The routine divergence (main moved, no conflicts, suite green) lands at the boundary with no human and no agent session — the #267 strand-and-wait disappears.
- The merged tree is always suite-verified before it reaches the host branch — a property the ff-only path never had (it only ran the session's own suite in the sandbox, on the unmerged tree).
- A conflicting or suite-red merge now costs one bounded repair attempt per invocation and leaves a TRACKED artifact (the merge-blocked bug) instead of a refusal record only the next launcher reads.
- The gate's suite run doubles the suite cost for the reconcile case (once in the sandbox during the session, once host-side on the merged tree); `AFK_TEST_TIMEOUT_SECS` bounds it. The ff path is unchanged.
- git < 2.38 hosts degrade to the #188 behavior exactly (refuse, guide, human) — the capability probe makes the version requirement visible instead of failing deep in the plumbing.

Pinned by `afk-run/afksyncrunner.test.mjs` (the four gates + the hook-failure cell) and `afk-run/afkqueue.test.mjs` (the boundary landing, the repair budget, the bug filing/update/sweep).
