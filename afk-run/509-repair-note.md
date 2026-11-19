# Repair record — the 2665d13 strand (#509, merge-blocked bug)

Ticket #509 is the merge-blocked artifact of the 2026-11-09T11:59:25Z boundary refusal
(classified `non-ff`, labeled `ready-for-agent`, repair attempts failed: 0). Its recorded
strand: tip `2665d13` — four commits on base `489caa0` (#488):

- `967e0d7` #489: comment-gate reads worktree/index content once per run
- `ec23f57` #490: decompose the scaffold's pi extensions
- `aa49c4f` #491: batch per-iteration filesystem and subprocess I/O in the 20 flagged suites
- `2665d13` #492: decompose the eleven over-complex test helpers

## Arrival state (this session, 2026-11-09 evening)

- `afk/staging` == `main` == `402a46a`; `git merge-base --is-ancestor 2665d13 main` fails —
  the recorded tip is orphaned, reachable from no branch.
- `rev-list --count` both directions of `main...afk/staging`: `0 / 0` — staging is empty; the
  boundary has nothing left to land of the strand itself.
- The repair the ticket names (merge main INTO `afk/staging`, or rebase onto main) is a no-op:
  staging already sits on main's tip.

## The repair already applied, and its in-tree evidence

The strand was rebased and landed before this session opened:

- `backup/main-before-rebase-20261109-115441` preserves the pre-rebase strand position
  (`aa49c4f`, #491) — the safety copy a rebase repair leaves behind.
- Main's reflog shows the fast-forward landing of `b552100` (#492), i.e. the strand's replay
  `8207a3c` (#489) → `add4098` (#490) → `92b803d` (#491) → `b552100` (#492), rebased onto
  `4b40fc7` (#503), entered main's first-parent history; #493, #494, #498, #505–#508 followed.
- The leftover detached worktree `tmp/afk-reconcile-42908-*` at `5d48ef9` is the refused
  boundary's suite-gate probe worktree — the 11:59 refusal's own residue, prunable host-side.

## Patch-equivalence, verified (the acceptance's "or patch-equivalent after a rebase repair")

Per-commit patch hashes (`git show --format= <sha> | git hash-object --stdin`):

| stranded | landed | equal? |
| --- | --- | --- |
| `967e0d7` (#489) | `8207a3c` | yes |
| `ec23f57` (#490) | `add4098` | yes |
| `aa49c4f` (#491) | `92b803d` | yes |
| `2665d13` (#492) | `b552100` | yes |

The commit TREES of the two stacks differ — `b552100` also carries what main gained between
`489caa0` and `4b40fc7` (#503's merged-tree progress line and its test) — that delta is main's
own progress absorbed by the rebase, not a strand difference; the per-commit patches are
byte-identical, which is what the rebase-repair cell requires.

## Checks run this session

- `bash bin/lib/afksync.sh --preflight` → exit 0 (no named repair).
- `npm test` after a fresh `npm ci` → `# fail 0`; the captured baseline (`/tmp/suite-baseline.txt`,
  titles of `not ok`) is empty — zero pre-existing failures, nothing new introduced.

## Why this note lands as #509's own commit

The launcher's sweep can close a merge-blocked bug two ways: the recorded tip becoming an
ancestor of the host branch (never true for a rewritten tip), or staging gone/empty with every
recorded `#<n>:` ref closed. The strand's fast-forward landing predates this session and did not
run the boundary's close-on-merge hook, so the refs' tracker state was never driven by it; the
sweep cannot prove the rebase cell from inside this sandbox, and #509 would be re-picked every
invocation with no repairable strand left. A `#509:` subject reaching main is the third way the
contract itself names — close-implies-merged, the bug closed with the landing sha — and the note
is the durable record of why main carries the strand's work under rewritten shas.

## Left for triage (not session work)

- If #489–#492 are still open while their subjects sit on main, closing them is the push
  straggler check's job (`.github/scripts/straggler-close.sh`), the AFK pick's once they are
  `ready-for-agent` (#873), or a human's — an agent session never closes tickets, and `gh` is unreachable in the sandbox.
- Host-side cleanup owned by the launcher/human: the prunable worktrees (`tmp/afk-reconcile-42908-*`,
  the two `vito/20261109-*`) and the backup branch once no repair needs it.
