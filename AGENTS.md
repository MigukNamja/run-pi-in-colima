# AGENTS.md

## Running the checks

- `npm test` — every domain's suite, in parallel.
- `node --test test/<file>.test.mjs` — one suite (e.g. `node --test guards/promptbudget.test.mjs`).
- `npm run verify` — the local CI mirror over the domains this diff touches; `bash .github/scripts/verify-local.sh --list` names the steps, `--only <step>` runs one, and `--all` is the whole-tree landing form, never an interactive session's. A landing names the steps it ran and skipped.
- `npm run gate` — the push layer's exact command, by hand.
- `test/` is end-to-end only: kit `harness/`, repo pins `guards/`, extension pins `payload/`.
- Portable fixtures: `guards/portability.test.mjs` forbids host-specific binaries in tests, scripts and `.github/scripts/`; a finding names the line, the portable replacement and the allowance path — never a bypass.

New files aim for at most 200 lines and functions at most 50, the hard fail is 300 / 75, and a new file over soft carries a `Soft-limit: <path>: <reason>` commit trailer.

## Shell command prefixes

- Prefix all but `git`, `gh`, `npm` or `node` commands with `bash`.

## Handing steps to a human

When work requires steps only the human can run, hand over a **script**: **consult the advisor first**, and if there is another way, take it rather than waiting.

- State preconditions up front (directory, tools, credentials); create the bash script in `.scratch/` and have its output land in a logfile in `tmp/` the agent reads back.
- **Prove the step is theirs, then fingerprint both machines** — the workspace is the host tree mounted rw (one git dir), so a step "on their Mac" is often already done here: `git log -1` first.
- **Budget every handoff: ≤2 steps, ~1 minute of human time.** Longer procedures split into sequential handoffs (the next lands when the results come back) or become a `wizard` script. Completed steps are recorded on the ticket, never re-listed; the paste-back list is ≤6 items.

## An interactive session ends at merge

**End an interactive session at its first landed merge.** The merge is the deliverable; host validation is a new session. AFK runs are exempt: their own prompt already bounds each one-ticket session.

- **Ready to merge:** run `VERIFY_BASE=$(git merge-base main HEAD) VERIFY_HEAD=HEAD bash .github/scripts/verify-local.sh --only health --only reachability --strict` once and report the verdict; editing stays lenient.

- **The brief is a handoff, not a farewell.** Post it as a ticket comment — it carries what landed (shas), what to run, and what "green" means, so the next session starts from evidence instead of this transcript.
- **The next task belongs to the next session**, however small it looks from inside the context that merged.
- **A verified branch is merged, not offered** — asking the human to approve the merge turns a finished ticket into a waiting room.

## The advisor trigger counts failure density

**Consult the advisor when one evidence bundle shows more than one distinct root cause** — a human paste-back, a CI run the agent reads in full, a test log under analysis. Two consecutive materially equivalent failed attempts, or a fix that recreates an earlier failure, still trigger it.

- **Equivalence is not the count.** Failures tracing to two distinct roots trip the trigger even when no two of them are equivalent — a wave of failures that are distinct symptoms of a single root never fires it.

## HITL decision prompts

Lead with a **plain-language framing** before any options: name the situation in domain terms, show the collision concretely, state what the decision changes, and word each option as the change the user will observe. Compose it before the options, never as a recovery after the user replies. Round format: the `grilling` skill.

- **Diagnostic output floors at `tail -n 40`**; a tail inside `$( )` keeps its own N.

## Gates and comments — the pointers

[`docs/architecture/gates.md`](docs/architecture/gates.md) is the enforcement inventory — one row per gate: what it judges, its executor command, every wiring site, the floor layer, its exit codes; the suites that pin each row are the rulings; [`comment-gate/README.md`](comment-gate/README.md) holds the comment policy and its allowlist. Read `docs/architecture/gates.md` before changing a hook, a workflow, a `verify-local` step or a gate script.

- Do not bypass the gate: benign findings get a scoped `[[allowlists]]` entry in `.gitleaks.toml`; a restored comment gets an allowlist entry — never a bypass.
- Manual terminal commits are exempt **by design**.
- Never write code comments: the why goes in the commit message, vocabulary in `GLOSSARY.md`.
- No decision records exist; behaviour is described by code and tests, the `why` by commit messages, vocabulary by `GLOSSARY.md`, enforcement by `docs/architecture/gates.md`.

## Agent skills

- **Issue tracker** — GitHub Issues on `MigukNamja/run-pi-in-colima`, via the `gh` CLI. A ticket's commits carry `#<n>: <what changed>` subjects and the launcher's closure parses them; `gh issue close` is forbidden in session prompts. See `docs/agents/issue-tracker.md` for the straggler check and the triage labels.
- **Domain docs** — single-context: one `GLOSSARY.md` at the repo root. See `docs/agents/domain.md`.
- **Prompt prefix cost** — what one session's prompt prefix costs and what each lever would save: [`docs/agents/prefill.md`](docs/agents/prefill.md#the-lever-table).
- **Architecture map** — `docs/architecture/domain-map.md` is the entry point. A service folder's `README.md` is authoritative over the map's summary; [`docs/architecture/host-tree.md`](docs/architecture/host-tree.md) and [`docs/architecture/scaffold-payload.md`](docs/architecture/scaffold-payload.md) carry the one-line purposes, so do not infer a domain's behaviour from `bin/lib/` file names.

## Exploratory work lives in `.scratch/`

Probes, recon scripts and throwaway experiments go in `.scratch/` (gitignored) — never a tracked `spike/` folder beside source. Whatever the experiment proves is the deliverable: a tracked note beside the service `README.md` or a ticket comment. The instrument is deleted when its ticket closes; `git show <sha>:<path>` recovers it.

## Host-tree hygiene

An AFK run may be in flight at any moment, so an interactive session must **not leave uncommitted tracked edits in the host main tree** when it idles or ends its turn: commit the work to a side branch, or `git stash push -m "<session> <what>"` before stepping away. The end-of-run sync (#188) merges into exactly this tree; git refuses a dirty one, and the run's commits stay stranded on `afk/staging` until a human repairs it.

- **"Inert for the in-flight run" is an invalid judgment.** No session can know which files a future sync will need to rewrite.
- **Self-check before stepping away**: `git status --porcelain --untracked-files=no` — empty output means launch-safe. Untracked or ignored scratch (`.scratch/`, `docs/research/`, `tmp/`) is exempt: the preflight and git's refusal trigger on **tracked** files only.
- **Never prune worktrees.** No code or session runs `git worktree prune`: it silently deletes the registration of a worktree whose path cannot be statted (a sandbox restart does this), and the strand it carried goes with it. A registered worktree that will not stat is repaired (`git worktree repair <path>`); `bin/afk-doctor.sh worktrees` reports them, and `guards/noprune.test.mjs` pins the absence in runner and script code.
- **Side worktrees live inside the workspace mount**, under `.scratch/` or `tmp/` — never beside it (`/home/agent/ws-<n>`) nor under .sandcastle/worktrees/. Only the workspace is a virtiofs mount whose .git/worktrees/ persists; a worktree on the sandbox overlay is wiped by a restart, shows `prunable`, and sandcastle's own `git worktree prune` then deletes its registration.
- If the preflight refuses, follow the repair it names on stderr (`bash bin/lib/afksync.sh --preflight`): commit, stash, or discard — never mid-merge, never force.
- Pi session transcripts land in `.sandcastle/pi-sessions/`, machine-local and gitignored — read them to reconstruct a session, quote findings into ticket comments.
