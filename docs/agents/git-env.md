# Never run a hook or the suite with `GIT_*` set

A suite run with `GIT_DIR`, `GIT_WORK_TREE` or `GIT_INDEX_FILE` in the environment aims every fixture's `git` at the real repository (#910). The first incident set `core.bare=true`, moved `main`, `afk/staging`, `origin/main` and a feature branch to fixture commits, and overwrote the working-tree `.gitignore`.

This bans the environment and hand-running a hook, not pushing: an interactive session pushes its own branch with the pre-push hook running normally. An AFK session does not push — its workflow's `publish` node pushes after the gates.

## What stops it

- The suite preload (`harness/lib/netguard.cjs`) deletes the repo-location variables from every test process and every subprocess it spawns.
- The runner strips them again from the environment it hands to a domain child (`.github/scripts/domainslib/child.mjs`). Git hands a hook its own repository, so a run a hook started carries the leak into every domain whose command is not a suite and therefore carries no preload.
- `npm test` and `npm run verify` compare `core.bare`, `core.worktree`, `HEAD` and the checked-out branch before and after, and exit 1 naming the change and the repair.
- Both hold `core.bare=false` as an invariant before they measure the tree: a repository they find bare is set back to false, named in the output, and the run exits 1. The run that finds it pays for the repair, so the tree is usable to everything after it.
- `.github/scripts/verifylocallib/repo-location.txt` is the one list of location keys, and every scrub reads it: the preload, the suite clone, the domain-child environment and the gate step's helper. A key one of them gained is a key all of them strip.
- `npm run verify` itself strips the list before it dispatches a step (`repo_location_scrub`, `.github/scripts/verify-local.sh`), so no step — suite, scanner or script — inherits the repository the hook handed the run. It refuses to run when the list is unreadable rather than proceeding with the leak in it.
- A verify-local step that runs tests does so through `node_test_without_repo` (`.github/scripts/verifylocallib/tools.sh`), which strips the same list. That step is the one place the leak reaches a test process from inside a hook, and `.github/scripts/test/repoenvinvariant.test.mjs` pins it.
- Neither the preload nor the compare covers `node --test <file>` run by hand.

Nothing in the tree writes `core.bare` to a value that is not `false`, and `.github/scripts/test/repoenvsuicide.test.mjs` pins that over every tracked file: a fixture that needs a bare repository makes one with `git init --bare`, and `drift()` is judged on a snapshot handed to it. The three incidents all started from a test that set the key and cleared it on the next line, and a run killed between the two — the 120s deadline a loaded shard puts on a file — left it bare for everyone sharing the repository. The same file proves the boundary has teeth: a fixture commit run under a leaked `GIT_DIR` lands in the fixture, and the same commit without the scrub reaches the repository the hook carried.

## What a session does

- Never export a `GIT_*` variable. Git sets that environment itself for a hook, which is why a hook is never run by hand. The one carve-out is `GIT_CEILING_DIRECTORIES`: `resolve_tmpdir` (`.github/scripts/verifylocallib/tmpdir.sh`) exports it, set to the repo root, only when no directory outside a repo can run programs and the suite scratch falls back to the repo's `tmp/` (#1302). `netguard.cjs` leaves it alone.
- Non-repo test fixtures come from `nonRepoDir` in `harness/lib/nonrepodir.mjs`: a directory outside any repo, with `GIT_CEILING_DIRECTORIES` set to its parent.
- Rehearse a push in a throwaway clone, never in the host tree or one of its worktrees: `git clone --no-hardlinks . tmp/rehearse-<n>`, then `npm ci && npm run gate` there, then delete the clone.
- Before a command that runs the suite or a hook, save `git config --local --list` and `git for-each-ref` to `tmp/`, and diff them afterwards.

## Repair

`git config core.bare false` — which `npm test` and `npm run verify` now do themselves when they find it, then restore each moved ref from `git reflog` (`git update-ref`), `git reset` the index, and `git checkout -- .gitignore`. A fixture commit has the subject `base`, `edit` or `human commit mid-run`.
