# AGENTS.md

## Running the checks

- `npm test` — every domain's suite, in parallel.
- `node --test test/<file>.test.mjs` — one suite (`node --test guards/promptbudget.test.mjs`).
- `npm run verify` — the local CI mirror over the domains this diff touches; `bash .github/scripts/verify-local.sh --list` names the steps, `--only <step>` runs one, and `--all` is the whole-tree landing form, never an interactive session's. A landing names the steps run and skipped.
- `npm run gate` — the push layer's command.
- Orphan gate: the gates table.
- `test/` is end-to-end only: kit `harness/`, repo pins `guards/`, extension pins `payload/`.
- Portable fixtures: `guards/portability.test.mjs` forbids host-specific binaries in tests and scripts; a finding names the fix and the allowance path — never a bypass.

New files aim for at most 200 lines and functions at most 50, the hard fail is 300 / 75, and a new file over soft carries a `Soft-limit: <path>: <reason>` commit trailer.

## Shell command prefixes

- Prefix all but `git`, `gh`, `npm` or `node` commands with `bash`.

## Handing steps to a human

When work requires steps only the human can run, hand over a **script**: **consult the advisor first**, and if there is another way, take it rather than waiting.

- State preconditions up front (directory, tools, credentials); put the bash script in `.scratch/`, its output in a `tmp/` logfile the agent reads back.
- **Prove the step is theirs, fingerprint both machines** — the workspace is the host tree, mounted rw, so a step "on their Mac" is often already done here: `git log -1` first.
- **Budget every handoff: ≤2 steps, ~1 minute of human time.** Longer ones split into sequential handoffs or a `wizard` script. Completed steps go on the ticket, never re-listed; the paste-back list is ≤6 items.
- **Mac host:** before any script for the Mac, read `docs/agents/host-profile.md`.

## Merging in interactive sessions

- **Ready to merge:** run `VERIFY_BASE=$(git merge-base main HEAD) VERIFY_HEAD=HEAD bash .github/scripts/verify-local.sh --only comments --only secrets --only assertions --only docscope --only agentsbudget --only ccn --only depgraph --only filelength --only complexity --only health --only reachability --strict` once and report the verdict; editing stays lenient. The list is the push layer's less `suite` and `soft`, plus the merge-side exceptions in `docs/architecture/gates.md`.

- **The brief is a handoff, not a farewell.** Post it as a ticket comment: what landed (shas), what to run, what "green" means.

## The advisor trigger counts failure density

**Consult the advisor when one evidence bundle shows more than one distinct root cause** — a human paste-back, a CI run read in full, a test log under analysis. Two consecutive materially equivalent failed attempts, or a fix that recreates an earlier failure, still trigger it.

- **Equivalence is not the count.** Failures tracing to two distinct roots trip the trigger even when no two are equivalent; distinct symptoms of a single root never fire it.

## HITL decision prompts

Lead with a **plain-language framing** before any options: name the situation in domain terms, show the collision concretely, state what the decision changes, and word each option as the change the user will observe. Compose it before the options, never after the user replies. Round format: the `grilling` skill.

- **Diagnostic output floors at `tail -n 40`**; a tail inside `$( )` keeps its own N.

## No GitHub Actions

- No workflows or actions directories, no `uses:`/`runs-on:` YAML, no "run in CI" step; the local hooks and `npm run verify` are the floor. Schedule gates locally (#1198-#1200).
- Only an explicit human instruction in a ticket overrules this; `guards/noactions.test.mjs` pins it.

## Gates and comments — the pointers

[`docs/architecture/gates.md`](docs/architecture/gates.md) is the enforcement inventory — a row per gate: what it judges, its executor, wiring sites, floor layer and exit codes; the suites pinning each row are the rulings; [`comment-gate/README.md`](comment-gate/README.md) holds the comment policy and its allowlist. Read `docs/architecture/gates.md` before changing a hook, a workflow, a `verify-local` step or a gate script.

- Never bypass the gate: benign findings get a scoped `[[allowlists]]` entry in `.gitleaks.toml`, a restored comment an allowlist entry. Manual terminal commits are exempt **by design**.
- Never add runpath back (`guards/norunpath.test.mjs`).
- The egress deny (unshare and docker rungs) was removed on purpose; never add a kernel network-closure layer back; the in-process guard (`harness/lib/netguard.cjs`) is the test phase's closure (`guards/noegressdeny.test.mjs`, #1472).
- Never write code comments: the why goes in the commit message, vocabulary in `GLOSSARY.md`.
- No decision records exist; behaviour is described by code and tests, the `why` by commit messages, vocabulary by `GLOSSARY.md`, enforcement by `docs/architecture/gates.md`.

## Agent skills

- **Issue tracker** — GitHub Issues on `MigukNamja/run-pi-in-colima`, via the `gh` CLI. A ticket's commits carry `#<n>: <what changed>` subjects and the launcher's closure parses them. Read with `gh issue view #<n> --json title,body,comments`; `docs/agents/issue-tracker.md` has the straggler check and triage labels.
- Never touch `GH_HOST`; use `-R`.
- **Domain docs** — `docs/agents/domain.md`
- **Prompt prefix cost** — [`docs/agents/prefill.md`](docs/agents/prefill.md#the-lever-table).
- **Architecture map** — `docs/architecture/domain-map.md` is the entry point. A service folder's `README.md` outranks the map's summary.

## Exploratory work lives in `.scratch/`

Probes and throwaway experiments go in `.scratch/` (gitignored), never a tracked `spike/` folder. Keep what it proves as a note beside the service `README.md` or a ticket comment; delete the instrument at close.

## Host-tree hygiene

An AFK run may be in flight at any moment, so an interactive session must **not leave uncommitted tracked edits in the host main tree** when it idles or ends its turn: commit to a side branch, or `git stash push -m "<session> <what>"`. The end-of-run sync (#188) merges into this tree; git refuses a dirty one and the run's commits strand on `afk/staging`.

- **Never export `GIT_*`, never run `.githooks/*` by hand**, and rehearse a push only in a throwaway clone under `tmp/` ([`docs/agents/git-env.md`](docs/agents/git-env.md)). An interactive session pushes its own branch, hook running normally. An AFK session does not push — its `publish` node does after the gates.
- **Self-check before stepping away**: `git status --porcelain --untracked-files=no` — empty means launch-safe. Untracked or ignored scratch (`.scratch/`, `docs/research/`, `tmp/`) is exempt.
- **Never prune worktrees.** `git worktree prune` drops the registration of any worktree that will not stat (a sandbox restart does this). Repair instead: `git worktree repair <path>`; `bash bin/afk-doctor.sh check worktrees` lists them.
- **Create each side worktree with `bin/side-worktree.sh <name> [base]`** — it registers the worktree locked, on `work/<name>`; a bare `git worktree add` needs `--lock`. `bin/worktree-rm.sh <path>` removes one.
- **Prefer `git clone --local` into `.scratch/` to a linked worktree**; new tests use clones.
- **Side worktrees live inside the workspace mount**, under `.scratch/` or `tmp/` — never beside it (`/home/agent/ws-<n>`) nor under .sandcastle/worktrees/: only the workspace is virtiofs, so an overlay worktree is wiped by a restart, then pruned.
- If the preflight (`bash bin/lib/afksync.sh --preflight`) refuses, follow the repair it names: commit, stash, or discard — never mid-merge, never force.
- Pi session transcripts land in `.sandcastle/pi-sessions/` (machine-local, gitignored).

## Related repositories

- **.scratch/cezar** is a clone of the Cezar fork (MigukNamja/cezar-fork, work on branch `vito`). Inside it, follow that clone's own `AGENTS.md`; this repo's gates do not run there.
