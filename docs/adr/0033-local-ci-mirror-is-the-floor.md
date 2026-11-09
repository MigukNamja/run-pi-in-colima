# ADR-0033: while a hosted runner is unavailable, the local push gate is the floor

**Status:** Accepted · 2026-11-07 · supersedes the "hosted CI is the floor" clause in ADR-0016 and ADR-0032 · the gate is `.githooks/pre-push` delegating to `.github/scripts/verify-local.sh --strict` · decisions in 0016 and 0032 otherwise unchanged

Three gates in this repo were written on one premise: a hosted workflow runs the same check after the fact, so the local hook may be forgiving. `.githooks/pre-commit` scans only agent-made commits, behind `PI_CODING_AGENT`; the comment gate's staged check inherits the same exemption; `.githooks/pre-push` ran the repowise ratchet and skipped loudly when the tool was absent. The premise held only while a runner dispatched. Hosted Actions is account-usage-blocked on this private repo and `main` carries no protection or rulesets (#413), so the premise is not reliable here, and a document that asserts it describes enforcement the repo may not have on the day it is read.

The gap is concrete rather than theoretical. Before this decision, a human's own commit reached `origin` with **no** comment check, **no** secret scan and **no** complexity check — only the shape ratchet, and only if repowise happened to be installed — because the commit-time hooks exempt manual commits by design and the runner was the backstop. The one step every landing shares, agent or human, is the push.

## Decision

**The push is the enforcement boundary. `git push` runs the comment gate, the gitleaks scan and the complexity baseline over exactly the commits being pushed, for every committer, and blocks the push if any of the three refuses — including when a tool is missing.**

`.githooks/pre-push` holds no copy of those commands. It resolves the range (`origin/main..HEAD`), refuses to run for a ref that is not `HEAD` (branch delete, tag push) or for a range with no commits, then calls `.github/scripts/verify-local.sh --strict --only comments --only secrets --only complexity` — the same executor the workflows' jobs defined (#413). `--strict` is the difference from a human's `npm run verify`: a step whose tool is absent becomes a **failed** step instead of a loud skip, because with no runner there is no second chance at an unrecoverable leak. The install line naming the pinned version and checksum is printed either way, so the remedy is one copy-paste.

Three properties are load-bearing:

- **Scope is the pushed range, not the whole tree.** `nocomments check --base` and `gitleaks git --log-opts <base>..HEAD` judge only the commits in flight, so the ~10k legacy comment lines and the tree's existing findings do not block work that does not touch them — the same added-lines-only discipline ADR-0016 already used.
- **Cost is seconds, not minutes.** The blocking three are ~3 s on this tree. The multi-minute `npm test` and the macOS-sensitive suite stay out of the hook: they remain `npm run verify`, a deliberate human act, and CI's job when a runner returns. This is the reason the "make the hook run the whole mirror" option is rejected below and not merely deferred.
- **The advisory step stays advisory.** The repowise health ratchet (ADR-0032) still exits 0 when repowise is absent, because shape debt is recoverable by the next commit. Its skip line no longer points at a workflow that cannot dispatch; it prints the pinned install line and says what stays unratcheted. A finding it does report still blocks.

The commit-time hooks keep their jobs unchanged: `pre-commit` is early feedback for agent commits, and its fail-closed behaviour (a missing gitleaks blocks an agentic commit) is now consistent with the push instead of stricter than it.

## Considered options

- **A self-hosted runner.** Would restore a genuine independent floor. Rejected: the cost is a long-lived process and its security surface on the owner's Mac, for a private repo whose whole workload is one operator.
- **Extend `.githooks/pre-push` to run the whole mirror, suite included.** Rejected on latency: a multi-minute `npm test` in front of every push gets bypassed within a week, and a gate people bypass is worse than a smaller gate they tolerate. The three cheap checks are the subset worth paying seconds for.
- **Gate the three at commit time for everyone, dropping the `PI_CODING_AGENT` exemption.** Rejected as the primary fix: complexity has no staged-content mode (ADR-0032), and a commit-time gate still says nothing about what reaches `origin`.
- **Drop the macOS job and keep the rest.** Rejected: it saves minutes by giving up the GNU-vs-BSD divergence check, which is the one thing the macOS job exists for.
- **Leave the documents as they are and add the push gate.** Rejected: `AGENTS.md` would keep telling agents that "CI is the floor", which is exactly the stale claim that let the gap open.

## Consequences

- **This is weaker than hosted CI, honestly so.** The mirror runs the same commands on the same machine as the same operator. It is not independent verification: nothing detects a landing whose operator skipped the gate.
- **macOS coverage is genuinely absent, not mirrored.** The macOS job's purpose is catching GNU-vs-BSD divergence; only a Mac serves it, and a local push gate on one machine proves nothing about the other.
- **What restores the old floor:** the hosted allowance resetting, a plan change, or a self-hosted runner. All are owner-only actions, none is a code change, and the workflows stay in the tree as the definition to re-enable.
- **Residual, recorded and not fixed:** `git push --no-verify` skips the hook entirely and nothing backstops it — the repo runs no server-side hooks. `git hash-object`/`commit-tree` plumbing skips hooks; a script the agent runs which itself commits is invisible to the extension. A clone without `git config core.hooksPath .githooks` has no gate at all, so that one line stays part of provisioning.
- **A missing tool blocks a landing.** With no runner, "install gitleaks/node/python3 first" is the price of a verifiable push; the hook's output carries the checksum-pinned command for this architecture.
- **The `PI_CODING_AGENT` exemption of manual commits no longer matters for these three**: both kinds of committer meet the same gate at the push.

## Amendment, #523: the suite step is change-scoped, and the landing form is `--all`

The decision above keeps the model — the local mirror is the floor, and the suite stays out of the push hook on latency grounds. It does not require the suite step to run the whole tree on every invocation. `npm run verify`'s `suite` step now resolves the domains a diff touches from `domains.json` and runs those domains' suites plus an always-run cross-domain contract group; the rule and the domain table live in [`docs/architecture/gates.md`](../architecture/gates.md) (`## Change-scoped selection`), and the pin is `test/domainmap.test.mjs`.

This narrows no floor claim, because the claim was never about a developer's iteration. `.githooks/pre-push` still carries only the three blocking gates and never the suite (ADR-0041 declines it on latency), so scoping the human's `npm run verify` changes what a working edit pays, not what a push is refused by. **A landing runs `npm run verify -- --all`**, which is the whole tree in one command; the scoped form is what an edit under development costs. `test.yml` and `macos.yml` are unchanged and still run `npm test` over every glob, so a hosted run, when one dispatches, is the full suite.

The reduction's own residual is recorded in the gates page: the selector trusts `domains.json`'s ownership, so a prefix declared too narrowly, or a contract whose consumer list is incomplete, leaves a suite unrun for that diff. That is why the landing form is `--all` and why the map is pinned in both directions to the tree, `package.json` and the table beside it.
