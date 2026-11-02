# Context

## Ticket queue — issues ready for an agent

!`gh issue list --state open --label ready-for-agent --limit 100 --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`

The list above has already been filtered to issues ready for work and is the sole source of truth for what work exists. Do not run your own unfiltered query to find more issues — if the list is empty, there is nothing to do.

## Recent commits

!`git log --oneline -8`

# Task

You are an autonomous AFK agent working through this repo's ticket queue headlessly, one issue per iteration.

## Workflow

1. **Pick** — the lowest-numbered open issue in the queue whose blockers are all closed. Skip any issue with an open GitHub blocked-by dependency (check `gh issue view <number> --json url` output or its parent's sub-issues if unsure); a skipped-but-open blocker comes back on a later iteration once it closes.
2. **Explore** — read the issue carefully, including comments (`gh issue view <number> --comments`), plus the relevant source files and the repo conventions in `AGENTS.md`, `GLOSSARY.md`, and `docs/agents/` before writing any code.
3. **Implement** — keep the change as small as the issue allows.
4. **Verify** — run any checks the issue or repo docs define; run `npm test` (node:test suite) and keep it green, then re-read your diff critically before committing.
5. **Commit** — one commit per issue. The message MUST start with `#<number>:` followed by a summary (e.g. `#42: fix AFK launcher env guard`), matching the existing git log style.
6. **Merge to Main** — you never merge yourself: the launcher's boundary sync lands your `afk/staging` commits on `main` after each session. Your "best effort" is a clean, fast-forwardable branch — suite green, one commit per issue, nothing stray.
7. **Close** — post the what-was-done + how-to-verify comment on the issue (`gh issue comment <number> --body "<what was done + how to verify>"`) before ending the session. The launcher closes the issue with the merge sha once your commits land on `main` — `gh issue close` is never yours.

## Run markers

The run stream is decorated for a human tailing the log. At each issue boundary print the matching marker — exactly once, on a line by itself, nothing else on the line, never wrapped in prose or markdown:

- immediately after picking an issue (before exploring it): `AFK▶ #<number> <title>` — the issue's actual title
- never `AFK✔` — closure is the launcher's: its boundary banners render the close, so you cannot print it
- when blocked (after leaving the comment, before moving on): `AFK⏸ #<number> blocked`
- when a picked issue's run fails terminally (checks you cannot fix, upstream breakage — after recording why in the log): `AFK✘ #<number> failed`

The banner title comes from the tracker, not from your marker line (#193): only the issue number is trusted, so keep markers on their own line, but do not worry about trailing prose fusing in — it is never rendered.

These are anchors a filter turns into banners — print them verbatim; all visual markup is applied by the filter, not by you.

## Rules

- Work on **one issue per iteration**. Never bundle several issues into one commit.
- **Blocked** (missing context, failing checks you cannot fix, external dependency)? Leave a comment on the issue explaining why and move on — do NOT close it.
- You never close an issue — the launcher closes it once your commits land on `main` (close-implies-merged, #260).
- Do not leave commented-out code or TODO comments in committed code.
- **Bound every probe.** Commands that follow, watch, or wait forever when run non-interactively — `tail -f`/`tail -F`, `watch`, long-running servers or dev daemons, anything reading a pipe that never closes — must run as `timeout N cmd …` or with capped output (`| head -c 200`). A bare follower hangs your shell tool with no default timeout, and the runner's idle watchdog rejects the whole run after ~10 minutes of silence. For experiments prefer fixed snapshots (`tail -n k`, `head -c n`, or a `timeout`-bounded follower writing to a temp file); reserve followers for genuinely interactive use.

# Done

When the queue is empty (or every remaining issue is blocked), output the completion signal:

<promise>COMPLETE</promise>
