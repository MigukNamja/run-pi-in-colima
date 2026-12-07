# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: `gh issue close <number> --comment "..."`

### Titles are plain English

Write the title as one plain sentence a human understands without reading the body: the observable problem — what someone would see go wrong. Name components the way a person speaks of them (`herdr command`, not `spawnSync`); mechanism detail, internal codenames, and parenthetical asides belong in the body, where there is room to explain them. Test: read the title alone — if it needs the body to make sense, rewrite it.

Example: "If the herdr command hangs, the whole interactive session freezes with no way to recover", not "Interactive TUI freezes without recovery if the herdr CLI hangs (un-timeout'd spawnSync on every ladder tick)".

This section outranks other guidance: where a skill, template, or hunt output suggests title phrasing that conflicts with it, this section wins.

### Declared scope (what the pre-night landing notice reads)

A ticket body may carry a fenced `paths` block under a `## Scope` heading:

    ## Scope

    ```paths
    .github/scripts/verify-local.sh
    afk-run/src/diffcov.mjs
    ```

One **literal** repo-relative path per line; a line starting with `#` is a comment, blank lines are ignored, and nothing else is stripped. `bin/afk.sh`'s launch runs `afk-run/src/scopenotice.mjs` over the open `ready-for-agent` queue and prints one advisory `==> AFK landings:` line naming the tickets whose declared scope needs a human landing (an unexempt `.sh` outside `bin/`), because that refusal is decidable from the path alone and the morning is then expected instead of a surprise.

- **Optional.** A ticket without a block is an ordinary ticket; a block that is wrong costs nothing worse than today — the landing gate judges the real diff, not the declaration. The one refusal is the lock-ON pick check below.
- **Lock-ON refusal (`AFK_HUMAN_ONLY=1`).** The night does not pick a ticket whose declared path equals, sits under or contains an entry of `.github/scripts/human-only-paths.json` (whole path segments; `./` and a trailing `/` ignored); it relabels the ticket `ready-for-human` and comments the overlapping paths once. A glob line is refused too. With the lock off nothing changes.
- **`# excludes: <path>`.** Inside the `paths` block, a line `# excludes: test/a.sh` subtracts one locked file from a declared folder (a split ticket declares `test/` and leaves two pinned files alone). It may name only an exact locked entry that sits under a declared folder; anything else, or a folder with a locked entry left unexcluded, refuses the ticket. A scope naming a locked file exactly has no escape. It is a planning hint: the read-only mounts, pre-commit hook and landing gate still enforce the lock.
- **Literal paths only.** A glob (`tools/*.sh`) cannot be classified by name and is reported as unclassifiable rather than guessed at.
- **It does not choose the label.** The routing stays the pick filter: `ready-for-agent` is what the night picks. A ticket whose *work* is agent-doable but whose *landing* is a human's keeps `ready-for-agent` and declares the scope; a ticket worth no night at all is `ready-for-human` and is never picked.

### A story that needs a new package

- A needed dependency is its own `ready-for-human` install ticket: it changes the manifest and lockfile, lands from the terminal, warms the sync cache and rebuilds the image.
- The dependent story declares `Blocked by` that ticket and stays out of `ready-for-agent` until it is closed and the rebuilt image is in place.
- An agent that finds it needs a package stops, comments on the ticket naming the package, and relabels it `ready-for-human`. It does not install and does not edit the manifest or lockfile. The AFK session contract carries the same instruction.

### Close-implies-merged (trunk-based dev, #260)

An issue is closed only when its work is reachable from `main`. The AFK launcher owns closure: at each ticket's landed boundary it parses the `#<n>:` commit subjects that reached the host branch and closes those issues with the merge evidence; the agent never closes (`gh issue close` is forbidden in session prompts — `gh` is for reading and commenting only). A closure that fails (tracker unavailable, gh error) is fail-soft: the issue stays open, and the **push-straggler check** (`.github/scripts/straggler-close.sh`; no workflow runs it since #1197; since #1198 a daily Cezar automation runs it with `--fetch --cursor tmp/straggler-cursor --dry-run`, a human approves the list, and the real run closes, sweeps umbrellas and advances the cursor) closes landed-but-open issues by rescanning the landed range. The AFK pick is a third closer (#873): a ticket relabeled `ready-for-agent` after its push never sees another push, so when the pick skips an open `ready-for-agent` ticket whose `#<n>:` commits are on the host branch it closes it with the `main` shas — unless a `do-not-close`/`hold` label holds it, or the evidence is ambiguous (more `#<n>:` commits only on `afk/staging`, a revert on `main`, an agent note whose newest `review:` line is `unavailable` (a later review supersedes it) or a blocked status), in which case it relabels it `ready-for-human` with a handoff comment. Two consequences for humans and agents:

- **Commit subjects are the ticket link**: land work with `git commit -m "#<n>: <what changed>"` — closure, attribution, and the straggler check all derive from these subjects. An issue landed without a `#<n>:` subject is invisible to all three. The corollary binds just as hard: the check matches any commit whose **subject begins** `#<n>:` (a subject-prefix glob; body mentions never match), so never prefix a spec/triage/docs-only commit with the ticket number — reserve the prefix for commits that land the ticket's work, or the issue closes before its work exists.
- **Don't close by hand what isn't merged** — and conversely, an open issue whose `#<n>:` commits are already on `main` is a straggler: leave it (the check closes it on the next push to `main`; the AFK pick closes it if you relabel it `ready-for-agent`) or close it with the merge sha in the comment.

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

### The stranded-branch check (#1385)

The three closers above all key off a commit reaching the host branch, so a `cez/*` branch whose `#<n>:` work never reached `main` is invisible to them: its ticket looks unworked and the queue picks it again from `main`. `.github/scripts/stranded-branch-check.mjs` names that work instead of losing it. It scans local `cez/*` branches for `#<n>:` commits unreachable from `origin/main`, and calls a branch stranded when its run is demonstrably not alive — the cockpit's run registry (`.ai/cezar/runs.json`, overridable with `--registry`) names the run `done` or `cancelled` — or, when liveness cannot be determined, its tip is older than `--threshold` hours (default 24); a branch whose run may still be alive is never named. Each stranded finding relabels its ticket `ready-for-human` and posts one handoff comment naming the branch, its tip and the idle duration (the #873 pattern; the `stranded-branch-check: <branch>` marker line in the comment keeps it idempotent across nights), then leaves the branch untouched. It never deletes or force-pushes a branch, never opens a PR, never closes an issue, and fails soft on tracker errors. Documented invocation for the daily schedule (the Cezar automation is registered in the cockpit, after the command lands): `node .github/scripts/stranded-branch-check.mjs --dry-run` — same findings, zero tracker writes.

### The security advisories check (#1403)

The nightly advisories automation used to prompt an agent to run `npm audit`. Inside the sandbox that POST (`/-/npm/v1/security/advisories/bulk`) is refused by the credential proxy — its npm route is read-only — so the check saw no advisory and its "nothing to do" was a refusal indistinguishable from a clean tree. The check is now `.github/scripts/dependabot-alerts.mjs`, which reads GitHub's own Dependabot alert list: GitHub matches the lockfile server-side, and the endpoint is an ordinary authenticated read.

It files one `ready-for-agent` ticket per open high or critical alert. The body carries a marker line `dependabot-alerts: <alert number>:<CVE or GHSA id>`; the alert number is what makes a close decidable, the advisory id is what makes filing idempotent, so a standing ticket is never filed twice across nights and a returning advisory reopens its ticket instead of duplicating it.

**A close needs a positive read.** A ticket closes only when this check reads that alert back and it says `fixed`, `dismissed` or `auto_dismissed` — the API's three non-open states. Absence from the open list is *not* evidence: Dependabot alerts disabled, a token that cannot see them, and a proxy answering `[]` are all indistinguishable from "nothing is open", so an alert this read cannot settle leaves its ticket open. Open issues carrying no marker are not this check's business and are never touched.

A refused read, a payload that is not a list, or a failed tracker write exits `1` — never a silent pass; an empty alert list is data and exits `0`. `--dry-run` prints what it would do and writes nothing.

**"Zero alerts" and "cannot see alerts" look alike on this endpoint**, and telling them apart is the failure this check exists to fix. What is *proven* is that the script refuses loudly rather than reading a refusal as a clean tree: the alert list unreadable (a 403 from the proxy or GitHub, an unreadable payload) exits `1`, and an alert read that 404s is unknown, never settled, so no ticket closes on it.

On 2026-12-07 the REST list and the GraphQL `vulnerabilityAlerts` count both read zero with `hasVulnerabilityAlertsEnabled: true`, and a human reading the repository's Security → Dependabot tab confirmed Open 0 / Closed 0 with "Dependency files checked yesterday". Those three agreeing is what makes the zero trustworthy — and the tab is the load-bearing one, because the two API reads came from the same token against the same backend and would agree on a wrong answer. No known-non-empty alert list was ever returned by this token as a positive control, so **do not treat the two API reads alone as proof**: when a zero matters, read the tab.

```
gh api 'repos/OWNER/REPO/dependabot/alerts?state=all&per_page=100'
gh api graphql -f query='{ repository(owner:"OWNER", name:"REPO") { hasVulnerabilityAlertsEnabled vulnerabilityAlerts(first:1){ totalCount } } }'
```

Dependabot alerts also pause on repositories GitHub considers inactive (a 2026-11-10 changelog, rolling out from 2026-12-08), another way a quiet endpoint is not a clean one.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number> --comments` and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42` and fall back to `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). GitHub reports `issue_dependencies_summary.blocked_by` (open blockers only, the live gate). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed. **Careful with the CLI shorthand:** `gh issue create --blocking <n>` reads as *this issue blocks `<n>`* — the **inverse** of "blocked by" — so a chain wired with `--blocking` comes out backwards. Verify with the `/dependencies/blocked_by` query after creating, or set the edge explicitly with the API call above.
- **Frontier query**: list the map's open children (`gh issue list --state open`, scoped to the map's sub-issues / task list), drop any with an open blocker (`issue_dependencies_summary.blocked_by > 0`, or an open issue in the `Blocked by` line) or an assignee; first in map order wins.
- **Claim**: `gh issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.

**Umbrella tickets (#876).** An umbrella ticket carries the `umbrella` label instead of `ready-for-agent`, and has no commits of its own, so the AFK pick never starts a session on one (a legacy `ready-for-agent` umbrella is still recognised by its children at pick time). Its children are the union of GitHub sub-issues and issues whose body's first line starts `Part of #N`; an open child skips it (label kept), and when every child is closed as completed with its `#<n>:` commit on `main` (a child closed as not planned or duplicate counts as done without a commit) the pick closes it with each child's closing date and commit. Unclear evidence relabels it `ready-for-human`; a failed tracker lookup changes nothing. `do-not-close`/`hold` withhold the close. The same settlement runs when a child changes (#1001): `.github/scripts/settle-parents.mjs` (its workflow is gone; `settle-parents.mjs sweep` is the scheduled form, run by `straggler-close.sh`, #1198), plus in-process calls from `settleLandedTicket`, the launcher's landed close and `straggler-close.sh` (closes made with `GITHUB_TOKEN` start no workflow). A child's parent is its first line `Part of #P` (or the sub-issue parent as fallback; a malformed first line or two parents leaves it unlinked, logged); the walk climbs at most three levels, closing an umbrella whose children are all done and reopening a closed one when a child is added or reopened. Runs are serialised per parent and the umbrella's state is re-read before acting.

No GitHub Actions workflow may run any of this: see [AGENTS.md](../../AGENTS.md#no-github-actions).
