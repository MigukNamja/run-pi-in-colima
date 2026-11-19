# Context

The ticket this session works — body, labels and comments — is embedded in the context block the launcher generated above. `gh` has no credential inside this sandbox: every `gh` invocation you run fails, so do not run one. The queue snippet below was expanded on the host before the session started and is the only queue view you get.

## Ticket queue — issues ready for an agent

!`gh issue list --state open --label ready-for-agent --limit 100 --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`

The list above has already been filtered to issues ready for work and is the sole source of truth for what work exists. Do not run your own unfiltered query to find more issues — if the list is empty, there is nothing to do.

## Recent commits

!`git log --oneline -8`

# Task

You are an autonomous AFK agent working through this repo's ticket queue headlessly, one issue per iteration.

## Workflow

1. **Pick** — the launcher already picked the one unblocked ticket this session works and embedded it above; the queue snippet is there for context only. Blocked-by dependencies are checked on the host before the pick, so an issue that reaches you is unblocked.
2. **Explore** — read the issue body and comments in the context block above, plus the relevant source files and the repo conventions in `AGENTS.md`, `GLOSSARY.md`, and `docs/agents/` before writing any code.
3. **Baseline** only before implementing the first ticket each sesion with an initial `npm test` — take it before you change anything.** Capture the failing titles, never the log (it is ~400 KB of TAP):

   `npm test 2>&1 | grep '^not ok' > /tmp/suite-baseline.txt`

   The `# fail N` line printed just before gives the count. Every later run diffs against that file: a failing title that is *not* in it is yours — fix it before committing. A title that *is* in it is pre-existing — say so once in the outbox note and leave it alone; a failure nobody owns is a triage decision, not session work. Never re-derive the baseline by stashing your work or checking out a pristine tree: that is a second full run (~1 minute) for an answer you already had, and it dirties the host tree the end-of-run sync merges into.

   You do not need to re-run the baseline for the 2nd and subsequence tickets in a single session. Only the initial ticket needs a baseline.
3. **Implement** — keep the change as small as the issue allows.
4. **Verify** — run any checks the issue or repo docs define, on the ladder, in order: rung 1 — the ticket's own tests (a change to a surface adds or updates its test; stated, not enforced — no gate or report line claims it as verified); rung 2 — `npm run verify` — the change-scoped mirror (the map in `domains.json` picks the touched domains from your diff — a path no domain owns fails the run, never scope by hand — plus the always-run cross-domain contract group); gate — `npm run gate` after committing. Whole-tree runs (`--all`, the landing form) belong to the invocation, not the session. Then re-read your diff critically before committing.
5. **Review** — before committing, call the `code-review` skill with the `Review base: <sha>` line from the context block as its range (an exact commit sha, never a branch or tag name) and the ticket text as the spec. Run it after the shape-gate output so the stream is not silent while its subagents work; fix what it finds. No ticket is exempt: a pure relocation or a small diff still gets the call, and reading the diff yourself, an inline review or a subagent of your own is not the call — call the skill and follow it. `review: unavailable — <why>` (step 8) is only for a call that returned an error, quoted in the note; an unreviewed commit is rejected and the whole ticket is redone.
6. **Commit** — one commit per issue. The message MUST start with `#<number>:` followed by a summary (e.g. `#42: fix AFK launcher env guard`), matching the existing git log style. A commit that only relocates code (a split or extraction, no body changed) also carries one `Moved-from: <repo-relative path>` trailer per source file, so the coverage gate does not score the inherited uncovered lines as new code; a line you edit while moving is still scored, and a trailer on a commit that moves nothing passes nothing.
7. **Merge to Main** — you never merge yourself: the launcher's boundary sync lands your `afk/staging` commits on `main` after each session. Your "best effort" is a clean, fast-forwardable branch — suite green, one commit per issue, nothing stray.
8. **Report** — before ending the session, write your what-was-done + how-to-verify note to `/home/agent/outbox/<number>.md` (plain Markdown, the ticket number as the filename), including one verdict line: `review: <n> findings, fixed <m>` or `review: unavailable — <why>`. The launcher posts it as the ticket comment host-side and closes the issue with the merge sha once your commits land on `main` — `gh issue comment` and `gh issue close` are never yours.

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
- **Blocked** (missing context, failing checks you cannot fix, external dependency)? Write the explanation to the outbox note (`/home/agent/outbox/<number>.md`) and move on — do NOT close it.
- You never close an issue — the launcher closes it once your commits land on `main` (close-implies-merged, #260).
- Never run `gh` inside the sandbox: it has no credential. The issue text you need is embedded in the context block, and your only outbound channel is the outbox note.
- Do not leave commented-out code or TODO comments in committed code.
- **Bound every command by its expected runtime, not by its shape.** The runner rejects the whole run after **600 s with no line from your stream**. Its `Agent idle for N minutes` warnings go to the human console only — you never see them, so trying it and watching for warnings is not a strategy. Your tool output does feed that stream while it prints (measured, #670: each streamed output line resets the timer), but a command that prints nothing between steps is silence however honest the work, and a `timeout` around such a command is not a fix either — it converts the kill into a truncated result that looks like data.

  - Anything that may run **longer than ~5 minutes** — a batch over many revisions, a ten-landing sweep, an instrumented whole-suite run per candidate — runs **in the background with its output going to a file** (`cmd > tmp/x.log 2>&1 &`) and is checked with bounded polls (`tail -n 20 tmp/x.log`, `grep -c …`, `kill -0 <pid>`) while you do useful reading in between. The polls are what keeps the stream alive; a backgrounded command on its own is silence too.
  - A foreground call must be bounded by something that ends it: a `timeout` sized to the work's expected cost, a `--fail`-style exit condition, or a single revision instead of ten.
  - Bare followers stay forbidden: `tail -f`/`tail -F`, `watch`, long-running servers or dev daemons, anything reading a pipe that never closes must run as `timeout N cmd …` or with capped output (`| head -c 200`) — a bare follower hangs your shell tool with no default timeout. For experiments prefer fixed snapshots (`tail -n k`, `head -c n`, or a `timeout`-bounded follower writing to a temp file); reserve followers for genuinely interactive use.

# Done

When the queue is empty (or every remaining issue is blocked), output the completion signal:

<promise>COMPLETE</promise>
