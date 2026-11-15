# ADR-0063: a census judges content, not git state

**Status:** Accepted · 2026-11-14 · issue #679 · relates ADR-0034 (a gate's owning suite is the pin), ADR-0033 (the hook is the executor — there is no CI), ADR-0047 (a did-not-run is a failure, never a skip) · supersedes the advisory half of the AGENTS.md gate line added with #676

A gate's verdict must be a function of the tree's *content*. Ours were functions of git's *bookkeeping*. `test/libcoveragemap.test.mjs`'s #476 census enumerated the JS surface with `git ls-files` — the index, so a brand-new module is invisible until committed — while its sibling pin in the same file enumerated `bin/lib` with `readdirSync`, the filesystem, where the same module is visible immediately. Two censuses in one test file disagreed about what "the tree" is.

The cost showed up as a push refusal that could not have been predicted by the run that preceded it: `npm run gate` reported 7/7 green on a tree holding an unstaged `afk-run/src/scopenotice.mjs`, and the pre-push hook refused the same content one `git commit` later because the module had no `JS_MAP` row. Neither run was wrong about what it read; they read different sets.

## Decision

1. **A completeness census enumerates `git ls-files --cached --others --exclude-standard`.** Tracked ∪ untracked-not-ignored. The verdict is then independent of staging state: the dirty-tree run and the committed run agree, so a refusal arrives early with the message the push would have given. One helper, `test/lib/repofiles.mjs` (`repoFiles`, `unaccounted`), so the flag list exists once rather than nine times.
2. **`.gitignore` is the exclusion boundary.** No hand-kept denylist, in either direction. `.scratch/`, `docs/research/`, `tmp/` and `node_modules/` are hidden because git hides them, not because a scanner remembered them — the failure mode of a denylist is that it encodes exactly what has already been burned.
3. **An unstaged production file must FAIL the census, not be skipped.** This is the direction that matters: making the hook ignore untracked files would legalize precisely the false green that cost #676 a push cycle. With the union, "untracked" and "committed" produce the *same* verdict, which is the determinism being bought.
4. **Not every `git ls-files` call is a census.** A *tracked-ness assertion* — "is this path in the repo?" — keeps the index-only form, because the union would weaken it: `test/skilltool.test.mjs`'s `LOOSE_EXTENSIONS` rule exists because a host mirror would overwrite a *tracked* copy, `test/humanonlypaths.test.mjs` and `test/portability.test.mjs` guard committed trees, `test/promptbudget.test.mjs` asserts that a pointer's target is tracked. The distinction is the whole design: completeness vs membership.
5. **The refusal is self-healing up to naming the command.** `unaccounted(paths)` appends `on disk, not yet in the commit: git add <paths>`. The gate never stages for you: `git add -A` inside a gate mutates the human's index and reorders `gitleaks-gate`, which scans *staged* changes — one gate writing the input of another is not self-healing, it is an ordering hazard.
6. **The row itself is never auto-written.** A census row needs an owner and a description of how the file is exercised; that is judgment, and a generated `owner: "unknown"` row would satisfy the census while destroying its meaning. Naming the command is the ceiling.

## Alternatives rejected

- **A materialised snapshot of the judged tree** (`git checkout-index --prefix=<tmp>`, `GIT_INDEX_FILE`, a temporary commit). It is the textbook answer — Chromium's tree stamping, Bazel's declared-input actions, the pre-push hook patterns that copy the index into a temp dir all rest on "the judged input is explicit". Here it costs more than it buys: both `.githooks/pre-push:53` and `.github/scripts/verify-local.sh:118` resolve `--show-toplevel`, many suites spawn children that run git in the repo they are given, fixtures `git init` their own repos, and mtimes and absolute paths are assumed throughout a multi-minute suite. Under those assumptions a snapshot relocates non-determinism rather than removing it, and the relocation is untestable at gate cost.
- **A "the tree must be fully staged" precondition on the gate or the hook.** Redundant once the enumeration is normalised, and it blocks for a condition the union already judges correctly. It also breaks the legitimate dirty-tree run, which is the common interactive case.
- **Auto-staging inside `npm run gate`.** See decision 5 — it mutates the human's index and reorders the leak gate.
- **Normalising *every* `git ls-files` call.** See decision 4: it would quiet three membership pins and turn a refactor into a regression.

## Consequences

- **The pre-commit run means what the pre-push run means.** A new module now fails the JS_MAP census before it is committed, with the `git add` line and the row template, instead of failing after the commit message was written. The AGENTS.md line added with #676 ("the green run is over the committed tree") is withdrawn: the rule it described is now a property of the census itself, and prose that outlives its mechanism teaches the wrong lesson.
- **A stray scratch module in a production path now refuses.** It is a real cost: a scratch `.mjs` under `afk-run/src/` demands a row. The mitigation is structural, not procedural — `.scratch/` is where experiments go (AGENTS.md), and it is gitignored, so it is `--exclude-standard`'s business.
- **The union is a no-op on today's tree.** No untracked source exists, so no census changes its answer; the change is visible only in the moment it matters.
- **Two diff-shaped gates already worked this way** (`.github/scripts/domains.mjs:137`, `.github/scripts/reachability-gate.mjs:79`, both `range ∪ worktree-diff ∪ untracked`) — this ruling is the census form of the convention those sites established, not a new one.
- **`test/repofiles.test.mjs` carries the red proof** in a temp fixture repo, never in this worktree: a fixture census cannot pollute the censuses it tests.
