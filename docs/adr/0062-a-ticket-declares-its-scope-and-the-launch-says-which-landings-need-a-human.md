# ADR-0062: a ticket declares its scope, and the launch says which landings need a human

**Status:** Accepted · 2026-11-14 · issue #676 · relates ADR-0061 (shell outside `bin/` is judged by name — the classification this reads), ADR-0060 (the changed-line gate), ADR-0047 (a did-not-run is a failure, never a skip), ADR-0034 (a gate's owning suite is the pin) · narrows ADR-0061 decision 5 (the pre-night guarantee is this, not the advisory branch check)

ADR-0061 made the landing's refusal a pure function of a file's path, and made the refusal route to a human without spending a repair session. That fixed the *morning*. It did not fix the *night*: #657 still burned an overnight invocation whose output no agent could land, because nothing said so before the run started. The refusal was knowable at 23:00 — the classification needs no diff, no capture, no measurement — but an open ticket carries no diff, so there was nothing to classify.

## Decision

1. **The ticket states its scope in a machine-readable block.** A ticket body may carry a fenced ```` ```paths ```` block under a `## Scope` heading: one literal repo-relative path per line, `#` comments and blank lines ignored. It is not required, it is not linted into a refusal, and a ticket without one is an ordinary ticket. The convention lives in `docs/agents/issue-tracker.md`; the parser is `scopeBlockFromBody` (`afk-run/src/scopenotice.mjs`).
2. **Literal paths only.** A glob (`tools/*.sh`) cannot be classified by name — the whole point of ADR-0061 is that a *name* decides — so a glob is reported as unclassifiable and ignored for the human-landing count. Guessing at a pattern's members would either over-report (every ticket touching `scripts/`) or under-report (the one file that matters), and a notice nobody trusts is worse than no notice.
3. **The classification is the gate's own function, imported, never re-derived.** `classifyDeclared` calls `diffcov.mjs`'s `classifyPath` — the same function the landing gate and `--scope-check` use. A notice that could disagree with the refusal it predicts would teach the human to ignore both.
4. **The launch prints the notice once, and it never blocks.** `bin/lib/afksync.sh --preflight` runs `node afk-run/src/scopenotice.mjs --root .` after the branch scope note; the module lists the open `ready-for-agent` queue once (the pick filter's own label, so the notice can never name a ticket the night will not pick) and prints one `==> AFK landings:` line naming the tickets whose declared scope needs a human landing, plus one line stating what the morning is. `bin/lib/afklog.awk` admits that prefix to the TUI console. Every failure arm — no `node`, no module, no `gh`, a gh error, unparsable output — is silence and exit 0.
5. **No new label.** The routing is the pick filter: `ready-for-agent` is what the night picks, `ready-for-human` is what it never picks (ADR-0061's `untraceable` routing writes the label after the fact). Adding a third label meaning "will block" would be vocabulary with no consumer — the queue does not read it and the human reads the launch line.
6. **The notice names the morning by reference, not by command.** It points at the merge-blocked bug's repair step and ADR-0061. A hard-coded `git merge afk/staging` in a startup line goes stale the first time the repair flow grows a kind.

## Alternatives rejected

- **A supplementary lifecycle label (`needs-human-landing`) instead of a declared scope.** It has no producer: it fires only when a human remembered to apply it, which is exactly the failure #657 demonstrates. The declared block is authored by the ticket's own writer *and* read by a tool, so the notice is mechanical rather than a memory aid.
- **Refusing the launch when a declared scope needs a human.** AFK mode's defining feature is that nobody is at the terminal; an unanswered question must not cost a night. The advisory is the whole mechanism.
- **Reusing ADR-0061's `--scope-check` for this.** It reads a *branch's* diff, which on a fresh main is empty and on a stale `afk/staging` describes work that already happened. The declaration is about what the night is *going to* produce, which only the ticket knows.
- **Deriving scope from the ticket's prose or its title.** Unreliable in both directions, and a wrong notice is worse than a silent one.

## Consequences

- **The night's expectation is stated before it starts.** One console line names the tickets whose landing is a human's, so a strand is an expected outcome rather than a surprise discovered at 04:00.
- **The convention is auditable and cheap.** A reviewer sees the declared paths in the ticket body; a wrong declaration costs nothing worse than today — the landing gate still judges the real diff, and the notice is advisory.
- **`afk-run` gains a fifth module with a CLI, run by the preflight.** Its contract is in `afk-run/README.md`; `afk-run/test/scopenotice.test.mjs` pins the parser, the classification, the render and every fail-soft arm, and `test/afksync.test.mjs` pins the call site's advisory shape (no `die`, stderr, guarded).
- **ADR-0061's excluded segments now bind shell too.** A `.sh` under `test/`, `fixtures/`, `dist/`, `coverage/` or `node_modules/` is out of the judged set on the same rule as `.mjs` — a fixture helper is nobody's landing. Found while wiring this: the shell branch had consulted only `bin/` and the exemption list, so a `.sh` test helper would have refused `untraceable`.
- **The list of declared-but-unclassifiable tickets is visible.** A glob is reported once per launch, which is the pressure that keeps declarations literal.
