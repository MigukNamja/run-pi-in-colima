---
name: task-triage
description: Triage stuck cezar tasks. Use when asked to check open tasks or worktrees for unpushed commits, push stranded task branches and open PRs, or archive finished tasks.
---

Sweep every unarchived cezar task, land what is stranded, and leave open only tasks that are _running_, _waiting for user_, or a true _puzzle_ (a real, unexplained failure a human must see).

Project id, API base and binary come from the environment: `$CEZ_API_URL`, `node "$CEZ_BIN"`; the project id is in `GET $CEZ_API_URL/api/v1/projects`. Task state lives in `.ai/cezar/runs.json` (fields `id`, `status`, `branch`, `archived`, `worktreePath`); `cez runs list` shows the same unarchived rows.

## 1. Inventory

`git fetch origin`, then read runs.json for runs with `archived` false. Compare against `origin/main`, never local `main`: local `main` is routinely dozens of commits behind.

For each run's branch record: status, commits unique to it, whether any `origin/*` branch contains its tip, and whether a PR has it as head.

- Unique commits: `git cherry origin/main <branch>`, lines starting `+`. Counting `origin/main..<branch>` over-reports when `origin/main` moved.
- Pushed: `git branch -r --contains <sha>`.
- PR: one bulk `gh pr list -R <repo> --state all --limit 400 --json number,headRefName`, matched on `headRefName`.
- Squash-merged work: also look for the commit subject in `git log --format=%s origin/main`.

Reviewer and quick-task runs fork from the author's branch and carry its commit. Identical SHAs are one commit; the author run is canonical, push once, and the rest need no push.

## 2. Classify

| State | Action |
|---|---|
| running, or waiting on a user question | leave alone |
| no unique commit, or tip on origin, or PR exists | archive (step 6) |
| unique commit, not pushed | resume (step 3), else push (step 4) |

Run status `done` does not mean landed: an `afk-ticket` run abandoned at its `progress` gate and later "continued" reads `done` with an unpushed commit.

## 3. Resume attempt

Read why the run stopped: the last `check-output` and `lifecycle` lines of `.ai/cezar/runs/<fullid>.ndjson`. A load or environment failure that has since been fixed on `origin/main` is a temporary failure.

Nudge once: `POST $CEZ_API_URL/api/v1/p/<project>/runs/<fullid>/continue` with `{"text": "..."}` (the full run id, not the 8-char prefix). Then read the new `continue-N` step in the ndjson. A real resume shows agent items; a step that ends in seconds with only "token usage not reported" did nothing, and the cause may be a transient backend outage. Retry once later; when it still does nothing, push the branch yourself.

## 4. Push

Push-ready means all three hold: the run adds a single commit, it rebases onto `origin/main` without conflict, and its issue is still open and not already fixed on `origin/main` by another commit. Anything else is a puzzle.

The pre-push hook gates the `HEAD` of the tree it runs in, so the branch must be checked out where you push. Push from one throwaway clone, serially, hooks on:

1. `git clone --local --no-hardlinks . .scratch/pushclone`; in it set `origin` to the GitHub URL and `git config core.hooksPath .githooks`.
2. `cp -a node_modules` from the main tree (`npm ci` fails when `$HOME` is read-only).
3. Per branch: `git checkout -f` then `git clean -fdx -e node_modules` so no state leaks between branches; `git fetch /path/to/repo cez/<id>:cez/<id> -f`, `git checkout cez/<id>`, `timeout 2400 git push -u origin cez/<id>`, then `gh pr create --base main --head cez/<id> --title "<commit subject>" --body "Closes #<n>"` (n from the `#<n>:` subject; no `Closes` line when the commit has none).
4. Run the loop under `nohup` with a log in `tmp/`; poll with `sleep` under 300s. Each push runs the suite for minutes.
5. Delete the clone at the end.

A gate refusal is a real finding only once the clone is ruled out: re-check the failure from git objects (`git show <branch>:<path>`), not the working tree. Then skip the branch, keep its run open, record the failing test and its log. Never `--no-verify`, never export `GIT_*`, never hand-resolve a rebase conflict.

## 5. Puzzles

A _puzzle_ is a run whose commit is unlanded for a reason that is neither infra (load, timeout, unwritable store, stale clone) nor a duplicate: a gate refusing the commit's content, a rebase conflict, a multi-commit branch, or an issue already fixed on `origin/main` by a different commit. Report its cause in one line each, for example "source edited, tracked rendered `.sandcastle` copy not re-rendered, so `servicefolder-twins` fails".

## 6. Archive

Done when every unarchived run is running, waiting, or a puzzle. Archive with `POST $CEZ_API_URL/api/v1/p/<project>/runs/<fullid>/archive` and body `{}`. It reclaims the worktree; the branch stays. Archive only after `gh pr view <n> --json state,headRefName,closingIssuesReferences` shows the PR open (or merged) on the run's branch, or the tip is on origin, and recompute the table after the push loop so a run that published itself is caught. Leave archived runs alone, and leave issues for the PR's `Closes` line.

## 7. Report

One table: run, issue, outcome (PR number, archived, puzzle with cause). Add archived runs that still hold unpushed commits for open issues, as an offer, not an action.
