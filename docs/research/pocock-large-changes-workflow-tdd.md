# Research: Matt Pocock's recommended workflow for large code changes (Wayfinder, spec → tickets → AFK implementation → review) and TDD with AI coding agents

**Status:** Research note, **v3**. v1 was the researcher subagent's draft; v2 adds the actionable pipeline-mapping section, incorporates an advisor challenge, and directly verifies what could be verified (tags, skill names, absence of TDD-enforcement CI — see [Sources](#sources)). v3 adds §7, a per-edge chaining-strength analysis of `/wayfinder` → `/to-spec` → `/to-tickets` → `/implement`, quoted from the raw SKILL.md files, the docs twins and the ask-matt router: **every inter-stage edge is advisory text; none is mechanically enforced** (all four are user-invoked skills, and user-invoked skills can never invoke each other). The v3 advisor pass then restructured §7.4 onto a two-axis classification (source/modality × scope), re-verified the five load-bearing quotes against the raw files, and added the §7.5 decision table. Built almost entirely from primary sources: the [`mattpocock/skills`](https://github.com/mattpocock/skills) repo (skill files, docs twins, CHANGELOG, PRs), `aihero.dev` pages (skills hub, skill changelogs, lessons, AI-coding dictionary), his conference talks on `ai.engineer`/`aietalks`, and the [latent.space interview](https://www.latent.space/p/wayfinder-skill) (2026-08-20). His X posts are quoted via third-party mirrors (X is not directly reachable from this environment) — mirror fidelity is flagged where it matters. Each load-bearing claim is cited inline with the key passage.
**Scope:** Answers four questions about Matt Pocock (TypeScript educator, AI Hero, author of the "Skills for Real Engineers" repo): (a) what **Wayfinder** is; (b) whether his large-change flow is *tickets → AFK agent execution → review*; (c) what he says about **TDD with AI coding agents** (red/green before or after spec, lessons, talks); (d) explicit **human-in-the-loop vs. delegable-to-agents** statements and spec-first/plan-first claims. Distinguishes (i) explicit recommendation, (ii) what he does himself, (iii) inference. All sources dated; retrieved 2026-10-18.
**Companions:** [herdr-agent-detection-in-colima.md](herdr-agent-detection-in-colima.md) (format template) · repo [AGENTS.md](../../AGENTS.md)

---

## Direct answer

**(a)** Wayfinder is genuinely **his** — a planning skill (`/wayfinder`) in [mattpocock/skills](https://github.com/mattpocock/skills), introduced in v1.1 (tag `v1.1.0`; the tag run `v1.0.0`–`v1.3.1` was confirmed via `git ls-remote` on 2026-10-18; [changelog 2026-07-08](https://www.aihero.dev/skills/skills-changelog-v1-1-wayfinder-to-spec-to-tickets-grilling-improvements)). It **plans and does not build**: for an effort "too big for one agent session" it charts "a shared **map** of **decision tickets**" on the issue tracker and resolves them "one at a time until the route is clear" ([docs/engineering/wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md)).

**(b)** Yes, with precision: his implementation half is exactly **tickets → AFK agent execution → review** — but the full large-change flow puts a planning half in front: *grill / wayfinder → to-spec → to-tickets → implement (AFK, TDD-driven) → code-review*. He said it himself on X (2026-07-11): "The flow for big work should be: /wayfinder -> /to-spec -> /to-tickets -> /implement … for coding I much prefer creating a spec and handing off implementation to an AFK agent."

**(c)** His TDD position is **red-green without the refactor step**: "Write the failing test first, then only enough code to pass it"; one vertical slice at a time; tests **only at seams agreed with the human before any test exists** (the spec stage agrees them); the refactor phase was deliberately dropped in June 2026 because "agents almost never performed it" — refactoring moved into the separate `code-review` session. Bulk-written tests "test imagined behavior, not observed behavior." No CI or hook in his repo enforces any of this — enforcement is the skill's stop-for-confirmation, `code-review`'s seam check, and human oversight (§3.6; verified 2026-10-18).

**(d)** Explicit HITL/AFK split, mechanically encoded: Wayfinder's `grilling`/`prototype` decision tickets are **HITL** ("An agent that answers its own grilling questions has broken it"), `research` tickets are **AFK**; the `tdd` skill "stops for your confirmation" before writing a test at an unagreed seam; the triage skill's `ready-for-agent` label means "fully specified, ready for an AFK agent" while `ready-for-human` marks what must stay with a person; `implement-spec` closes every run with `code-review`. Spec-first is an explicit, repeated recommendation, not an inference.

## Applying this to a forced-TDD pipeline (interpretation)

*This section maps the findings onto the question that prompted this note — "how do I force red-green TDD after the spec, but before implementation code?" It is the main session's interpretation, not a Pocock claim; the claim table (§5) marks it as inference.*

| User's pipeline stage | Pocock's equivalent | TDD insertion point |
| --- | --- | --- |
| Specification written | `to-spec` (or a cleared wayfinder map routed through it) | The spec **closes by agreeing the test seams** — the list of public boundaries tests may sit at. No test exists yet. |
| Implementation begins | `implement` per ticket (or `implement-spec` across the task graph) | The gate itself: **no production code before a red test at an agreed seam** — red before green, one vertical slice at a time |
| Review | `code-review` in a separate session | One axis **checks only agreed seams were used**; refactoring lives here, not in the loop |

Enforcement levers, in descending strength given his own evidence:

1. **Pre-agreed seam list inside the spec** — bounds what the implementer may test at all; his design routes seam agreement through `to-spec` precisely so it happens when "you have the whole feature in view" (§3.6, issue #607).
2. **`code-review` seam-compliance check** — his own closing gate: "`/code-review` checks that only agreed-upon test seams were used" (§3.3).
3. **Human watching the run** — his explicit fallback where strictness matters (§3.6).
4. Nothing stronger exists: no CI or hook in `mattpocock/skills` gates anything on test-first behaviour (verified 2026-10-18, §3.6). A repo wanting *mechanical* forcing would have to add it — e.g. making the seam list a required spec artifact and refusing ticket completion without a red-test record. That last suggestion is this note's inference, not his practice.

---

## Prompt, Agent(s), and LLM(s) Used

- **Agent (harness):** `researcher` — autonomous research agent in the pi coding agent harness, launched with the repo's research skill against primary sources (mattpocock/skills repo docs and skill files, aihero.dev pages, AI Engineer talk library, latent.space, X mirrors).
- **Researcher LLM:** `greenpt/glm-5.3-flash` (`PI_MODEL=glm-5.3-flash`, `PI_PROVIDER=greenpt`, recorded via `echo` in-session).

**Research question as issued:**
> Research Matt Pocock's (TypeScript educator, AI Hero) recommended workflow for large code changes, answering four sub-questions from primary sources: (a) what **Wayfinder** is (tool/workflow/course), (b) whether his large-change flow is tickets → AFK agent execution → review, (c) what he says about **TDD with AI coding agents** (red/green before/after spec; AI Hero lessons, blog posts, talks), and (d) explicit human-in-the-loop vs. delegable-to-agents statements and spec-first/plan-first claims. Prioritize primary sources. Note source dates, prefer most recent statements, and distinguish (i) explicit recommendations, (ii) what he does himself, (iii) inference/uncertainty. Correct the premise if Wayfinder is not his.

**v3 follow-up question as issued (2026-10-18):**
> For each adjacent pair in Matt Pocock's chain /wayfinder → /to-spec → /to-tickets → /implement, how strongly does the earlier stage push the user to run the next one? For each of the three edges, extract from PRIMARY sources (raw skill files at raw.githubusercontent.com/mattpocock/skills/main/... and the docs/engineering/*.md pages, plus the aihero.dev skill pages) the exact language each skill uses about its successor. Classify each edge on a strength scale (hard prescription / default recommendation / optional routing / silent), note whether chaining is enforced by mechanism or only advisory text, and answer the reverse/entry question: can each skill be used standalone, and how does the aihero.dev/skills hub "Main Flow" framing present the chain — mandatory sequence, recommended default, or one documented path among several?

**v3 researcher:** same harness, `researcher` agent; LLM `greenpt/glm-5.3-flash` (`PI_MODEL=glm-5.3-flash`, `PI_PROVIDER=greenpt`, recorded via `echo` in-session). All v3 primary fetches were made against `main` = `49dd158d` (verified unchanged via `git ls-remote` on 2026-10-18 — the same commit v2 recorded).

---

## 1. (a) What Wayfinder is — and the premise check

**Premise confirmed, not corrected: Wayfinder is Matt Pocock's.** It is a skill in his [`mattpocock/skills`](https://github.com/mattpocock/skills) repo ("Skills for Real Engineers"; repo created 2026-02-03, ~295k stars and last push 2026-10-13 as of retrieval; homepage [aihero.dev/skills](https://www.aihero.dev/skills)). It was graduated from `in-progress/` into `engineering/` in **v1.1**, announced in the [skills changelog of 2026-07-08](https://www.aihero.dev/skills/skills-changelog-v1-1-wayfinder-to-spec-to-tickets-grilling-improvements) (see also PR [mattpocock/skills#464](https://github.com/mattpocock/skills/pull/464), "v1.1: planning-skills unification (breaking) + wayfinder graduation").

**What it is, from his own docs** ([docs/engineering/wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md), retrieved 2026-10-18):

> "`wayfinder` takes an effort too big for one agent session. This is an idea whose **destination** you can name but whose route you cannot yet see. Wayfinder charts it as a shared **map** of **decision tickets** on your issue tracker, then resolves the tickets one at a time until the route is clear."

> "It plans and does not build. Every ticket asks a question, and the answer is a decision, not a slice of a build. The map is finished when nothing is left to decide before someone builds the thing. … When the map clears, wayfinder hands off and does not continue into code."

The skill file itself states the rule in one line: "**Plan, don't do** … Wayfinder is **planning** by default: each ticket resolves a decision, and the map is done when the way is clear, with nothing left to decide before someone goes and does the thing" ([skills/engineering/wayfinder/SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/wayfinder/SKILL.md)).

Key structural facts (all from [wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md)):

- **The map is a single tracker issue** labelled `wayfinder:map`, an "**index, not a store**", with four sections: **Destination** (named first, "because the destination fixes the scope you measure every ticket against"), **Decisions so far**, **Not yet specified** (the "**fog of war**"), and **Out of scope**.
- **The frontier** is "the set of open, unblocked, unclaimed tickets"; a session claims a ticket by self-assigning before doing any work.
- **Trigger is narrow and session-based:** "`/grill-with-docs` for single-session planning, `/wayfinder` for multi-session planning" — "the community shorthand is that wayfinder only makes sense if the work does not fit into a single session."
- **Not just greenfield:** "People use wayfinder routinely on legacy and half-built codebases … because much of the fog is 'what is already true here' rather than 'what should we do'."

He framed the origin personally in the [latent.space interview](https://www.latent.space/p/wayfinder-skill) (2026-08-20), sectioned by the host as "The /wayfinder Skill: Navigating the 'Fog of War' of Planning": he had been running many AFK (unattended) agents and found the *planning* stage the onerous one — coordinating sessions and context across a multi-session effort — which Wayfinder exists to solve (interview; see also [AI Hero skills changelog v1.1](https://www.aihero.dev/skills/skills-changelog-v1-1-wayfinder-to-spec-to-tickets-grilling-improvements)).

**Category:** it is a **skill/workflow** (a markdown-encoded procedure an agent loads), not a standalone tool, product, or course — though it is *taught* on [aihero.dev/skills](https://www.aihero.dev/skills) and demonstrated in his videos (e.g. [New Skills! v1.1](https://www.youtube.com/watch?v=A8mokin_YOs), YouTube, July 2026).

## 2. (b) The large-change flow: is it "tickets → AFK agent execution → review"?

**Yes for the implementation half; the full flow is spec-first with planning before tickets.** The pieces, all primary-sourced:

### 2.1 His own one-line answer (X, 2026-07-11)

Three days after shipping v1.1 he posted the clarification (quoted via third-party mirrors — the original post was unreachable from this environment, so the blockquote below is a **flagged paraphrase**, not a verbatim capture; wording consistent across [techtwitter](https://www.techtwitter.com/tweet/a436f193-d431-4dd6-aba4-c7a533d410dc) and [bittide](https://bittide.aicompass.dev/article/99dc5cd7-efc4-497d-ae98-a56e6801ca97)):

> "One clarification for folks using /wayfinder: The flow for big work should be: **/wayfinder -> /to-spec -> /to-tickets -> /implement**. Once the /wayfinder map is complete, you turn it into a spec. … Some folks are using /wayfinder as the ENTIRE flow - from grilling to prototyping to shipped work. It certainly can be used that way - I've been doing that for non-coding stuff like course creation. **But for coding I much prefer creating a spec and handing off implementation to an AFK agent**." — [@mattpocockuk](https://x.com/mattpocockuk), 2026-07-11

This is the single most load-bearing statement for (b) and (d): explicit recommendation + explicit personal preference ("I much prefer").

### 2.2 The published main flow (aihero.dev/skills and repo docs)

The [AI Hero skills hub](https://www.aihero.dev/skills) (27 skills, updated 2026-08-24 unless noted) presents a **Main Flow**: `grill-with-docs` → `to-spec` → `to-tickets` → `implement` → `code-review` — the repo's README calls the collection "real engineering - not vibe coding" ([README](https://github.com/mattpocock/skills)). Per-stage:

- **`to-spec`** turns a decided discussion into **a spec** ([docs/engineering/to-spec.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/to-spec.md)); its trigger table routes "work spanning sessions" to `/to-spec` → `to-tickets`, and a cleared wayfinder map to `/to-spec #<map_issue>`. A spec is a **decision record** (see the [spec dictionary entry](https://www.aihero.dev/ai-coding-dictionary/spec)).
- **`to-tickets`** slices the spec into implementation tickets. His sizing tip on X (2026-09-09, via [unrollnow mirror of status 2087111966854730148](https://www.unrollnow.com/status/2087111966854730148)): estimate the tokens the task needs, "Divide that total by 150k (the approx smart zone of SOTA agents)", and that's your ticket count — "A big refactor might be 1M tokens. That's 6.66 smart zone [sessions]."
- **`implement`** executes tickets: "implement, which drives `tdd` per ticket" and is "a simple work→feedback→commit loop" ([docs/engineering/tdd.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md)). It is the skill "you run against a ticket — the answer is almost always `/implement`" (same page).
- **`code-review`** reviews the diff "along two axes. **Standards** asks whether the code follows how this repo writes code. **Spec** asks whether the code does what the originating issue or spec asked for. Each axis runs in its own sub-agent so neither sees the other's reasoning" ([docs/engineering/code-review.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/code-review.md)).

### 2.3 The v1.3 escalation for large changes: `implement-spec` (2026-10-05)

The most recent statement of his large-change execution model is **v1.3** (tag `v1.3.0`, followed by patch `v1.3.1`; [changelog 2026-10-05](https://www.aihero.dev/skills/skills-changelog-v13-implement-spec-pr-retro-and-glossary-md); announced on X the same day, via [nitter mirror](https://nitter.cf/mattpocockuk/status/2107062474914550098): "/implement-spec (new) takes in a spec and tickets, and implements them with subagents"). The graduated skill reads the tickets **as a task graph** and runs **implementer subagents in their own worktrees** across the ready frontier of the dependency graph, merging through an **integration branch**, and closes the run with `code-review` ([skills/engineering/implement-spec](https://github.com/mattpocock/skills/tree/main/skills/engineering/implement-spec) + [docs/engineering/implement-spec.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/implement-spec.md); skill page [aihero.dev/skills-implement-spec](https://www.aihero.dev/skills-implement-spec), updated 2026-10-05). This is *literally* tickets → parallel AFK agent execution → review, at fleet scale.

### 2.4 The AFK handoff is encoded in his triage labels

His [triage](https://github.com/mattpocock/skills/tree/main/skills/engineering/triage) skill defines a five-label state machine whose pivotal distinction is: **`ready-for-agent`** = "fully specified, ready for an AFK agent", versus **`ready-for-human`** for work that must not be delegated ([skills/engineering/triage/SKILL.md](https://github.com/mattpocock/skills/tree/main/skills/engineering/triage); label vocabulary also in [triage-labels docs](https://github.com/mattpocock/skills/blob/main/docs/agents/triage-labels.md)). "AFK" is a defined term in his [AI-coding dictionary](https://www.aihero.dev/ai-coding-dictionary/afk): the agent runs to completion with no human at the keyboard.

**Verdict on (b):** *tickets → AFK agent execution → review* is an accurate compression of his implementation pipeline — and `implement-spec` v1.3 (Oct 2026) is exactly that, with worktrees and a task graph. But his *large-change* flow as recommended is longer: **plan (grill/wayfinder) → spec → tickets → AFK implementation (TDD-driven, subagents) → code-review (+ /pr, /retro)**. The tickets are never the starting artifact; the spec is.

## 3. (c) TDD with AI coding agents

His TDD doctrine lives in the `tdd` skill, its [docs page](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md) (retrieved 2026-10-18), the AI Hero page [aihero.dev/skills-tdd](https://www.aihero.dev/skills-tdd) (updated 2026-08-24), the lesson [My Skill Makes Claude Code GREAT At TDD](https://www.aihero.dev/skill-test-driven-development-claude-code) (updated **2026-02-10**), and the AI Engineer talk [Fixing the PR Bottleneck](https://ai.engineer/talks/LlgiOCmFG_w-fixing-pr-bottleneck) (YouTube `LlgiOCmFG_w`, 22:34, uploaded 2026-09-26).

### 3.1 Red before green — and the loop

From the skill file ([skills/engineering/tdd/SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/tdd/SKILL.md)):

> "**Red before green.** Write the failing test first, then only enough code to pass it."

From the docs page:

> "`tdd` builds a feature or fixes a bug test-first: one failing test, then just enough code to pass it, then the next behaviour."

### 3.2 Vertical slices, not bulk tests — "imagined behavior"

> "**Vertical slice.** Write one test at one seam, then the minimal implementation, then repeat. The first cycle is a **tracer bullet** that proves a single path end to end. The opposite is horizontal slicing: all the tests first, then all the code. **Tests written in bulk verify imagined behaviour.**" ([docs/engineering/tdd.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md))

The same argument, in the earlier lesson ([My Skill Makes Claude Code GREAT At TDD](https://www.aihero.dev/skill-test-driven-development-claude-code), updated 2026-02-10): "Tests written in bulk test imagined behavior, not observed behavior" — RED→GREEN cycles (test1→impl1→test2→…) observe real behavior as it emerges. The tracer-bullet idea has its own lesson, [Tracer Bullets](https://www.aihero.dev/tracer-bullets) (updated 2026-01-22).

### 3.3 Red/green *after* the spec: seams are agreed first

The order is: **spec agrees the seams → then red/green inside implementation.**

> "**Pre-agreed seam.** A seam is the public boundary you observe behaviour at without reaching inside. The rule has no exceptions. No test goes at an unconfirmed seam. In the full chain the seams are agreed earlier, during [to-spec](https://aihero.dev/skills-to-spec): '`/tdd` is told to only work at pre-agreed test seams, `/code-review` checks that only agreed-upon test seams were used.' Invoked on its own, `tdd` asks you directly." ([docs/engineering/tdd.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md))

And the HITL stop, from the skill file: "**Test only at pre-agreed seams.** Before writing any test, write down the seams under test and confirm them with the user." The docs page frames it as the skill's defining behavior: "It writes no test at a seam you have not agreed to first. Before any test exists, it names the public boundaries it intends to test at and **stops for your confirmation**."

### 3.4 The refactor step was deliberately removed (June 2026) — an agent-specific deviation from the book

This is his most distinctive AI-era TDD claim, and he is explicit that it diverges from canonical TDD:

> "**Red-green.** Write the failing test, then only enough code to pass it. Do not write code for the test after next. **There is no refactor phase.** The skill dropped it in June 2026 because agents almost never performed it, and because review and implementation work better as separate sessions. Refactoring belongs to [code-review](https://aihero.dev/skills-code-review)." ([docs/engineering/tdd.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md))

> "**Why doesn't it refactor? The description says 'red-green-refactor'.** Because the refactor step was removed and the description was not. The removal was deliberate. Agents almost never did the step, and keeping implementation and review in separate sessions works better. Whether the result still counts as TDD by the book matters less than whether the loop produces better code." (same page, [issue #589](https://github.com/mattpocock/skills/issues/589) tracks the wording mismatch)

In the [Fixing the PR Bottleneck](https://ai.engineer/talks/LlgiOCmFG_w-fixing-pr-bottleneck) talk he gives the same shape as advice (chapters: "green CI can certify the wrong thing"; tests should have "small interface, substantial behavior"; "move standards into a separate review context" — the code-review skill reads the repo's coding-standards file in its own subagent context; "make it work, then make it good" — explicitly analogized to red-green-refactor with the *refactor* half executed in a separate context from the *implementation* half; plus "never write the same review comment twice" → his `/retro` skill). Note: the talk page carries an "AI Engineer Code 2025" label, but the upload date is 2026-09-26 and its content (a then-in-progress `/pr` skill, `/retro` as his mechanism, current model generation) places recording in mid-2026, before v1.3 (2026-10-05). Exact conference date **unverified** — flagged rather than smoothed over.

### 3.5 `tdd` is a reference; `implement` is the driver

> "`tdd` is also a **reference**, not a driver. It contains the rules of the loop, and something else (you, or [implement](https://aihero.dev/skills-implement)) runs the session that applies them." ([docs/engineering/tdd.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md))

> "You have a spec or tickets and want the whole build run for you → [implement](https://aihero.dev/skills-implement), which drives `tdd` per ticket." (same page, "When to reach for it" table)

So in the large-change flow, the **AFK agent** is the one running red/green — per ticket — under the rules the human agreed at spec time.

### 3.6 Honest limits he documents himself

- The seam-choice prompt is the most-reported friction ([issue #607](https://github.com/mattpocock/skills/issues/607)): it "lists candidate seams by name only"; the workaround is to ask the agent for trade-offs before answering, or agree seams in `to-spec` "where you have the whole feature in view."
- Agents sometimes write the implementation before the test despite the skill; his docs quote a model admitting "I knew the skill said 'one test at a time, watch it fail for the right reason'. I read it. I just defaulted to my normal habit" — and advise: "If strict adherence matters for a particular slice, **watch the run** rather than trusting the skill to enforce it" ([docs/engineering/tdd.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md)).
- A known gap: nothing in the skill decides *whether* a change is worth the TDD loop at all ([issue #746](https://github.com/mattpocock/skills/issues/746), open).
- **No mechanical enforcement exists in his repo** (verified 2026-10-18): `.github/workflows` contains only `needs-info.yml`, `release.yml`, and `triage-label.yml` — repo-keeping automation, nothing that gates code on red-before-green; no hooks. Enforcement is therefore protocol (`tdd`'s stop-for-confirmation), review (`code-review`'s seam-compliance axis, §3.3), and human oversight ("watch the run"). His own June 2026 removal of the refactor phase — because agents skipped it — is direct evidence that skill-file rules alone do not constrain agent behaviour.

## 4. (d) Human-in-the-loop vs. delegable-to-agents; spec-first claims

### 4.1 The HITL/AFK vocabulary is explicit and mechanical

His [AI-coding dictionary](https://www.aihero.dev/ai-coding-dictionary/human-in-the-loop) defines **human-in-the-loop**: "humans pair with the agent during a session — reviewing, redirecting, or collaborating in real time" (contrasted with **AFK**, the agent running unattended). The distinction is not rhetoric — it is enforced by skill state machines:

- **Wayfinder ticket types** ([docs/engineering/wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md), table verbatim):

  | Type | Mode | Resolved by |
  | --- | --- | --- |
  | `grilling` | **HITL** | grilling + domain-modeling in a fresh session — "The default." |
  | `prototype` | **HITL** | the prototype skill, artifact linked from the ticket |
  | `research` | **AFK** | a research subagent, started at map time, run in parallel on a `research/<name>` branch |
  | `task` | Either | the agent where it can; otherwise "a precise checklist for the human" |

  With the hard rule: "Each ticket is either **HITL** (worked with a human who speaks for themselves) or **AFK** (driven by the agent alone). A HITL ticket resolves only through the live exchange. **An agent that answers its own grilling questions has broken it.**"

- **Triage labels**: `ready-for-agent` = "fully specified, ready for an AFK agent"; `ready-for-human` marks what stays with a person ([triage SKILL.md](https://github.com/mattpocock/skills/tree/main/skills/engineering/triage)).
- **TDD seam confirmation**: the agent must "stop for your confirmation" before any test at an unagreed seam (§3.3).
- **Code-review as the closing gate**: both `implement` and `implement-spec` end with `code-review`; in the PR-bottleneck talk his goal for review is "never write the same review comment twice" — humans push recurring judgments into standards files and retrospectives so agents stop repeating the mistake.

### 4.2 What is explicitly delegable, in his own words

- Implementation of well-specified tickets: "for coding I much prefer creating a spec and handing off implementation to an AFK agent" (X, 2026-07-11, §2.1).
- Research (outside-the-repo facts): AFK `research` tickets, run as parallel subagents ([wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md)).
- Bulk implementation at fleet scale: `implement-spec` runs "implementer subagents in own worktrees across the ready frontier" (v1.3, §2.3).
- Triage/desk-keeping: his AI triage comments must carry a disclaimer that they are agent-generated ([triage/AGENT-BRIEF](https://github.com/mattpocock/skills/tree/main/skills/engineering/triage)).

### 4.3 What stays with the human, explicitly

Deciding (grilling questions, destination-setting, spec sign-off), seam agreement before tests, the refactor/review judgments (`code-review` in a separate session), and anything labeled `ready-for-human`. The wayfinder docs even name the failure mode of blurring the line as "the most-reported failure with this skill": an agent writing production code mid-map — including one that wrote "this map carries execution" into its own Notes and later "read that line back as permission and built on a live server" ([wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md)).

### 4.4 Spec-first / plan-first: explicit, repeated, dated

- "But for coding **I much prefer creating a spec** and handing off implementation to an AFK agent" (X, 2026-07-11).
- The skills hub's Main Flow is grill → spec → tickets → implement → review ([aihero.dev/skills](https://www.aihero.dev/skills)); to-spec's trigger table sends anything spanning multiple sessions through a spec first ([to-spec.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/to-spec.md)).
- Wayfinder's end-state is a *spec to hand off* — its docs list "a spec to hand off" as a typical destination and route cleared maps through `/to-spec` → `/to-tickets` ([wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md)).
- v1.3 doubles down: `implement-spec` "takes in a spec and tickets" (X announcement, 2026-10-05) — implementation cannot start without them.

### 4.5 What he does himself (practice, as distinct from recommendation)

- He ships real projects this way: "If you're looking for a project I've shipped with my skills, Sandcastle is a great example. Check the issue history for specs/tickets the AFK agents closed. **889 commits, none of them hand-coded**" (X, via [techtwitter mirror](https://www.techtwitter.com/tweet/369cca2c-ff4b-4599-8843-447a766d4842), date not shown by mirror; project: [github.com/mattpocock/sandcastle](https://github.com/mattpocock/sandcastle)).
- "Heavy AFK-agent use" is how the latent.space interview (2026-08-20) frames his daily practice; Wayfinder exists because *he personally* found planning the bottleneck when running many unattended agents.
- He uses Wayfinder beyond code too: "I've been doing that for non-coding stuff like course creation" (X, 2026-07-11) — though for coding he prefers the spec → AFK handoff.

## 5. Claim classification (recommendation vs. practice vs. inference)

| Claim | Class | Basis |
| --- | --- | --- |
| Wayfinder is Pocock's planning skill (v1.1, 2026-07-08) | Explicit fact | [repo](https://github.com/mattpocock/skills), [v1.1 changelog](https://www.aihero.dev/skills/skills-changelog-v1-1-wayfinder-to-spec-to-tickets-grilling-improvements), PR #464 |
| Large-change flow: wayfinder → to-spec → to-tickets → implement | **Explicit recommendation** | X 2026-07-11 (**mirror-derived paraphrase**, original not read); [skills hub](https://www.aihero.dev/skills); [wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md) |
| Implementation runs AFK, then review | **Explicit recommendation** | [AFK dictionary](https://www.aihero.dev/ai-coding-dictionary/afk); `ready-for-agent` triage label; `implement-spec` design (v1.3, 2026-10-05) |
| "For coding I much prefer creating a spec and handing off implementation to an AFK agent" | **His own practice + recommendation** | X 2026-07-11 (**mirror-derived paraphrase**, original not read) |
| Sandcastle: 889 commits, none hand-coded; issue history shows AFK-closed specs/tickets | His practice | X post (mirror, undated); corroborated by the public repo's issue history (not independently re-counted here) |
| TDD: red before green, one vertical slice at a time | **Explicit recommendation** | [tdd SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/tdd/SKILL.md); [tdd.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md); lesson 2026-02-10 |
| Tests only at seams agreed *before* tests exist (spec stage) | **Explicit recommendation** | [tdd.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md) ("stops for your confirmation"); [to-spec.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/to-spec.md) |
| No refactor phase since June 2026; refactor lives in a separate `code-review` session | **Explicit recommendation** (with rationale) | [tdd.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md); PR-bottleneck talk (uploaded 2026-09-26) |
| Grilling/prototype tickets are HITL; agents must not self-answer grilling questions | **Explicit recommendation** | [wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md) |
| He personally watches/verifies agent runs where strictness matters | Inference (from his own advice) | "watch the run rather than trusting the skill to enforce it" is his documented advice; that he *always* does so is unverified |
| Spec → red-green ordering fits a pipeline that forces TDD after the spec | **Inference** (main session's mapping) | §"Applying this to a forced-TDD pipeline" — the ordering is his (sourced rows above); the *fit to this user's pipeline* is the mapping's conclusion, not his claim |
| Grilling/prototype HITL vs research AFK as a general rule | Sourced for wayfinder (verbatim table); generalized beyond it by inference | wayfinder.md carries the type/mode table verbatim (§4.1); its extension to the rest of the flow is the note's reading |
| Exact conference/date of the PR-bottleneck talk | **Unverified** | page label ("AI Engineer Code 2025") conflicts with upload date 2026-09-26 and internal evidence — flagged, not resolved |

## 6. Source timeline (newest statements preferred per claim)

| Date | Event / source |
| --- | --- |
| 2026-01-22 | [Tracer Bullets lesson](https://www.aihero.dev/tracer-bullets) (updated) |
| 2026-02-03 | [`mattpocock/skills` repo created](https://github.com/mattpocock/skills) |
| 2026-02-10 | [TDD lesson updated](https://www.aihero.dev/skill-test-driven-development-claude-code) — bulk tests = "imagined behavior" |
| 2026-06-18 | Skills v1.0 announced ([skills RSS](https://www.aihero.dev/skills/rss.xml)) |
| ~June 2026 | Refactor phase dropped from the TDD loop ([tdd.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md)) |
| 2026-07-08 | **v1.1**: `/wayfinder`, `/to-spec`, `/to-tickets` introduced ([changelog](https://www.aihero.dev/skills/skills-changelog-v1-1-wayfinder-to-spec-to-tickets-grilling-improvements); [PR #464](https://github.com/mattpocock/skills/pull/464)) |
| 2026-07-11 | X: "The flow for big work should be: /wayfinder -> /to-spec -> /to-tickets -> /implement … spec and handing off implementation to an AFK agent" (mirrors) |
| 2026-08-05 | v1.2 ([skills RSS](https://www.aihero.dev/skills/rss.xml)) |
| 2026-08-20 | [latent.space: The /wayfinder Skill](https://www.latent.space/p/wayfinder-skill) — origin story |
| 2026-08-24 | AI Hero skill pages last updated (tdd/to-spec/to-tickets/implement/code-review) |
| 2026-09-09/06 | X: ticket-sizing tip (÷150k "smart zone") (mirror) |
| 2026-09-26 | [Fixing the PR Bottleneck](https://ai.engineer/talks/LlgiOCmFG_w-fixing-pr-bottleneck) uploaded to AI Engineer talks library (22:34) |
| 2026-10-05 | **v1.3**: `/implement-spec` (spec + tickets → subagent implementers in worktrees), `/pr`, `/retro` ([changelog](https://www.aihero.dev/skills/skills-changelog-v13-implement-spec-pr-retro-and-glossary-md); X announcement) |
| 2026-10-13 | Repo last push (as of retrieval 2026-10-18) |
| 2026-04-24 | [Full Walkthrough: Workflow for AI Coding](https://www.aietalks.com/talks/full-walkthrough-workflow-for-ai-coding) conference recording (aietalks; 1:36:30) — corroborating walkthrough |
| 2026-10-18 | **Retrieval + direct verification (this note)**: repo `main` = `49dd158d`; tags `v1.0.0`→`v1.3.1` confirmed via `git ls-remote`; engineering skill names confirmed via the GitHub contents API; `.github/workflows` = needs-info / release / triage-label (no TDD-enforcement CI) |

## 7. Chaining strength between the stages (follow-up, v3)

*v3 question: for each adjacent pair in the chain `/wayfinder` → `/to-spec` → `/to-tickets` → `/implement`, how strongly does the earlier stage push the user to run the next one? All quotes below are verbatim from primary sources fetched 2026-10-18 against `main` = `49dd158d`; the five load-bearing SKILL.md/README/docs quotes were re-verified verbatim against the raw files during the v2→v3 advisor pass. The repo docs pages (`docs/engineering/*.md`) and the aihero.dev skill pages are verbatim twins — verified by side-by-side fetch of [skills-wayfinder](https://www.aihero.dev/skills-wayfinder) and [skills-to-tickets](https://www.aihero.dev/skills-to-tickets) against their repo twins (both `updatedAt` 2026-08-24; identical text); the `to-spec`/`implement` twin identity is presumed, so their quotes below are cited to the repo docs pages, which are primary in their own right. Relation to v2: v2 quoted his normative "The flow for big work should be …" (§2.1) as an explicit recommendation — that quote stands; §7 answers the different question of *how strongly the skills themselves push you along the route*, and finds the pushing is advisory at every edge.*

**Architectural fact that governs every edge:** all four chain skills are **user-invoked** — each raw SKILL.md carries `disable-model-invocation: true` in its frontmatter — and the repo README states the rule that follows from it: "**User-invoked** skills are reachable only when you type them (e.g. `/grill-me`); their job is to orchestrate. **Model-invoked** skills can be invoked by you _or_ reached for automatically by the agent when the task fits … **A user-invoked skill may invoke model-invoked skills, but never another user-invoked one.**" ([README](https://github.com/mattpocock/skills)). So *per the README's stated rule — a documented model, not something runtime-verified in the skill loader — no skill in this chain can invoke any other skill in this chain*; every inter-stage handoff is advisory text addressed to the human. **The human is the only enforcer of the chain.** The implement docs say this outright: "You invoke this by typing `/implement` yourself, and the agent won't reach for it on its own. It ships with `disable-model-invocation: true`, so no other skill can call it either. Wherever [ask-matt] or [to-tickets] says 'then `/implement` per ticket', **that is an instruction to you, not something the agent will do unprompted**" ([docs/engineering/implement.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/implement.md)). Non-enforcement is also stated design philosophy: the skills are "designed to be small, easy to adapt, and **composable** … Hack around with them. Make them your own" ([README](https://github.com/mattpocock/skills)) — explicit contrast with GSD/BMAD/Spec-Kit, which "try to help by owning the process".

### 7.1 Edge 1: wayfinder → to-spec — **default recommendation** (named and argued in docs/router; silent by name in the SKILL.md itself)

**The SKILL.md never names `/to-spec`.** Its handoff paragraph — the only forward-looking language in the file the agent loads — is generic ([skills/engineering/wayfinder/SKILL.md](https://raw.githubusercontent.com/mattpocock/skills/main/skills/engineering/wayfinder/SKILL.md)):

> "Wayfinder is **planning** by default: each ticket resolves a decision, and the map is done when the way is clear, with nothing left to decide before someone goes and does the thing. The pull to just do the work is usually the signal you've reached the edge of the map and it's time to hand off. An effort can override this in its **Notes**, carrying execution into the map itself, but absent that, produce decisions, not deliverables."

The closest it comes to a successor is the destination list: the endpoint "might be **a spec to hand off and iterate on**, a decision to lock before planning starts, or a change made in place like a data-structure migration" — "a spec", not the `to-spec` skill. Its small-effort exit likewise names nothing: "If this surfaces no fog … you don't need a map. Stop and ask the user how they'd like to proceed."

**The docs twin names it, three times, as the prescribed next step.** From [docs/engineering/wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md) (= [aihero.dev/skills-wayfinder](https://www.aihero.dev/skills-wayfinder)):

- Handoff sentence: "**When the map clears, wayfinder hands off and does not continue into code.**"
- Trigger table row: "**A cleared wayfinder map** | [to-spec], **then [to-tickets] and [implement]**"
- The anti-skip argument, in the most directly on-point passage found anywhere: "**The map is cleared. Didn't wayfinder already write the spec and make the tickets? Why do I still need `/to-spec` and `/to-tickets`?** No. Wayfinder's tickets are decision tickets, and by the time the map closes they are all closed too. What is left is a map full of linked decisions, which is not a build plan. [to-spec] collapses those linked decisions into one spec (`/to-spec #<map_issue>`), and [to-tickets] slices that spec into tracer-bullet implementation tickets. If you loop the map straight into [implement], you skip the collapse and lose the linked detail. **Go straight to implementation only when the effort turned out small. Some people run the shorter pipeline and report that it works.**"
- "Where it fits": "It **rejoins that chain at [to-spec]**, because a cleared map hands off and does not build." And the success criterion: "The session that finishes the map **points you toward a spec, not a pull request**."

The router skill states the same handoff as its on-ramp definition ([skills/engineering/ask-matt/SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/ask-matt/SKILL.md)):

> "When the map clears, **it hands off, it doesn't build**: merge onto the main flow at **`/to-spec`**, which collapses the map's linked decisions into a buildable plan, then `/to-tickets` and `/implement` as usual. Looping the map straight into `/implement` skips that collapse and throws the linked detail away, so go straight to `/implement` only when the effort turned out genuinely small."

**Why not "hard prescription":** the successor is named only in the human-facing docs and router, not in the SKILL.md the agent executes; the shortcut is explicitly licensed ("go straight to `/implement` only when the effort turned out genuinely small", "some people run the shorter pipeline and report that it works"); and the docs admit there is no enforcing stop — the "plan, don't do" rule "is the rule agents break most often" and "the skill has no hard stop" (§4.1). **Advisory text only; no mechanism.**

### 7.2 Edge 2: to-spec → to-tickets — **default recommendation on the multi-session branch only** (SKILL.md itself is silent — it stops at publish + label)

**The SKILL.md never mentions `/to-tickets`.** Its completion instruction is to publish the spec and label it ([skills/engineering/to-spec/SKILL.md](https://raw.githubusercontent.com/mattpocock/skills/main/skills/engineering/to-spec/SKILL.md)):

> "Write the spec using the template below, then publish it to the project issue tracker. **Apply the `ready-for-agent` triage label - no need for additional triage.**"

That label is the only mechanical-ish link out of the stage — and the docs twin documents it as the skill's **most-reported failure**, pointing *past* to-tickets rather than into it ([docs/engineering/to-spec.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/to-spec.md)):

> "**Why does the spec get the `ready-for-agent` label? I don't want an agent implementing off it.** The label means 'no further triage needed': the document is complete enough for an agent to work from. **It marks an input, not a work order.** But [AFK] agents that poll for `ready-for-agent` cannot see that difference. They will try to build the whole spec in one run instead of picking up the ticket slices. **This is the most-reported problem with the skill.** Until it changes, exclude the parent spec explicitly in your AFK agent's prompt, or remove the label after `/to-tickets` has run."

**The docs prescribe `/to-tickets` only on the multi-session branch** — the same trigger table routes single-session work around the entire spec stage:

| Where you are | What to run (verbatim) |
| --- | --- |
| You haven't decided anything yet | [grill-with-docs] first |
| Decided, and the work fits one [context window] | **[implement]: skip the spec** |
| Decided, and the work spans several sessions | **`/to-spec`, then [to-tickets]** |
| A [wayfinder] map has cleared | `/to-spec #<map_issue>` |

And the docs actively endorse skipping even the spec→tickets ordering when the work is small: "**Why not go straight from grilling to `/to-tickets` and skip the spec?** **Often you should.** The spec is worth its step only on multi-session work. … On a single-session change, that gives you nothing, and you pay for an extra synthesis step where the [model] can drift. **Go from grilling to `/implement`.**" The "Where it fits" section scopes the chain accordingly: "`to-spec` is a step in the main build chain, **but only on the multi-session branch of it**."

**Verdict:** a real default on the branch it exists for ("then [to-tickets]"; "Downstream, [to-tickets] cuts the spec into tracer-bullet tickets for [implement] to build"), but *silent in the SKILL.md*, explicitly bypassable above and below, and its one state artifact (the label) is documented as a misfire magnet, not a gate. **Advisory text only; no mechanism.**

### 7.3 Edge 3: to-tickets → implement — **optional routing** (the weakest edge by design: "no auto-dispatch mode. Dispatch is manual")

**The SKILL.md never mentions `/implement`.** It ends at the artifact ([skills/engineering/to-tickets/SKILL.md](https://raw.githubusercontent.com/mattpocock/skills/main/skills/engineering/to-tickets/SKILL.md)):

> "Apply the `ready-for-agent` triage label unless instructed otherwise; **the tickets are agent-grabbable by construction**."

> "Work the **frontier**: any ticket whose blockers are all done. For a purely linear chain that means top to bottom. Do NOT close or modify any parent issue."

**The docs twin then states, in terms, that dispatch to implementation is out of the skill's scope entirely** ([docs/engineering/to-tickets.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/to-tickets.md)):

> "**The tickets are published. How do I actually run them?** **The skill stops at the artifact, and there is no auto-dispatch mode. Dispatch is manual:** look at the board, count the tickets with no open blockers, and open that many agent sessions. Give each ticket a fresh context, and clear between them. [implement] does not reliably close or check off the ticket when it finishes, on GitHub or in local markdown, so **you update the ticket's state yourself**."

> "The tracker only decides whether anything can act on them in parallel. `to-tickets` produces the artifact; **running it (one session at a time, or a fleet) is your job, not the skill's.**"

"Where it fits" names the downstream ("Downstream is [implement], which builds one ticket per fresh session, driving [tdd] … and closing with [code-review]. [implement-spec] is the other way down"), and the trigger table routes small work *around* to-tickets ("The whole change fits in one context window | [implement], **skip the tickets**"; "If the whole change fits in one context window, you don't need this skill at all. Go straight to [implement]"). Note the state machine does not even self-advance: because `implement` never closes tickets, "the frontier" never visibly moves without the human — "If nothing gets closed, nothing ever becomes visibly unblocked" ([implement.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/implement.md)).

**Verdict:** the successor is named and a second executor offered (`implement-spec`), but the handoff is explicitly the human's job — the label makes tickets *grabbable*, not *dispatched*. **Advisory text only; no mechanism; the docs say so in the plainest language in the set.**

**Contrast — the one edge prescribed in a SKILL.md within this chain** (the only hard prescription we found in the four chain skills' files, not an exhaustive claim about the repo): `implement`'s own completion instruction names its successor and can be mechanically honoured, because `code-review` is model-invoked ([skills/engineering/implement/SKILL.md](https://raw.githubusercontent.com/mattpocock/skills/main/skills/engineering/implement/SKILL.md)): "**Once done, call the Skill tool with "code-review" to review the work.**" Even this is documented as fallible (a known bug: `implement` runs `code-review` before committing, so the review's fixed-point diff can be empty — "Commit first, then review against the point you branched from", [implement.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/implement.md)).

### 7.4 Strength classification table

A single strength ranking would conflate three different things: *who says it* (the SKILL.md the agent loads vs. the human-facing docs twin/router), *how imperatively they say it*, and *whether skipping is licensed*. Naming frequency in docs is not a strength proxy. The table therefore grades on **two axes — source/modality and scope** — instead of one scalar:

| Edge | SKILL.md (what the agent loads) | Docs twin / router (what the human reads) | Scope | Enforced by mechanism? |
| --- | --- | --- | --- | --- |
| wayfinder → to-spec | Unspecified — "it's time to hand off"; destination "might be a spec to hand off and iterate on" | **Recommendation, argued** — trigger table "A cleared wayfinder map → to-spec, then to-tickets and implement"; "merge onto the main flow at `/to-spec`"; anti-skip rationale ("skips the collapse and loses the linked detail") | Unconditional on the cleared-map path, with a licensed shortcut ("only when the effort turned out genuinely small") | **No** — advisory text; the SKILL.md never names the successor; override lives in agent-written Notes (§4.1) |
| to-spec → to-tickets | Unspecified — stops at "publish … Apply the `ready-for-agent` label" | **Recommendation, branch-scoped** — "`/to-spec`, then to-tickets" for multi-session work; the single-session row routes to "[implement]: skip the spec", and the skip is endorsed ("Often you should") | **Conditional** on the work spanning sessions; both neighbouring branches skip stages | **No** — the `ready-for-agent` label is documented as the set's most-reported failure; documented workaround: "remove the label after `/to-tickets` has run" |
| to-tickets → implement | Unspecified — "the tickets are agent-grabbable by construction"; frontier ordering only | **Routing among alternatives** — "Downstream is implement … implement-spec is the other way down"; "The skill stops at the artifact, and there is no auto-dispatch mode. Dispatch is manual." | Unconditional refusal to auto-dispatch; execution is the human's job by explicit statement | **No** — implement is un-invokable by any skill (`disable-model-invocation: true`) and never closes tickets; the state does not self-advance |
| *(contrast)* implement → code-review | **Imperative** — "Once done, call the Skill tool with \"code-review\" to review the work" — the only hard prescription found in the four chain skills' SKILL.mds | Same, plus a documented fallibility (pre-commit diff bug) | Unconditional | **Partially** — an in-session instruction to invoke a *model-invoked* skill, so the agent can actually do it; still agent-discretionary |

Read across the axes: wayfinder→to-spec and to-spec→to-tickets are comparable in *modality* (both are docs-twin recommendations, silent at the SKILL.md layer) but differ in *scope* — wayfinder→to-spec is unconditional with an argued anti-skip rationale, while to-spec→to-tickets exists only on the multi-session branch whose neighbours explicitly endorse skipping stages. Neither is ranked above the other: they are weak in different dimensions. The chain's only imperative (implement→code-review) is also its only mechanically *possible* handoff, because it targets a model-invoked skill.

### 7.5 Reverse/entry question: every stage is an entry point

The chain is reversible at every link; each skill's trigger table documents entering (and skipping) from anywhere:

- **wayfinder is not the trunk.** "wayfinder is a **situational on-ramp**, not the default starting point. **Most work still starts on the grill-led idea → ship chain.**" ([wayfinder.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md)). Single-session planning routes to `/grill-with-docs`, not wayfinder ("`/grill-with-docs` for single-session planning, `/wayfinder` for multi-session planning").
- **to-spec without wayfinder, and without to-tickets.** Its trigger table's first row is "[grill-with-docs] first" (the grilling chain, no map involved); it also feeds directly into `/implement` for single-window work ("[implement]: skip the spec" is the table's *row for decided single-session work* — the spec itself is what gets skipped there).
- **to-tickets without a spec.** "The plan is only in the conversation, never written up | `/to-tickets` reads the thread directly, **no spec needed**" ([to-tickets.md](https://github.com/mattpocock/skills/blob/main/docs/engineering/to-tickets.md)).
- **implement on anything.** Its trigger table accepts a bare ticket ("`/implement #42`"), a spec directly ("`/implement` directly against the spec"), or a conversation-only plan ("`/implement` right there, in the same window"), and routes elsewhere (grill skills, `/tdd` directly, `/code-review` directly) for the rest. It is also reachable from the triage on-ramp with *none* of the planning chain: triage "produces agent-ready issues, which **`/implement`** later picks up" ([ask-matt](https://github.com/mattpocock/skills/blob/main/skills/engineering/ask-matt/SKILL.md)).

**Decision table — which edges to actually run.** Both error directions matter: skipping a needed stage loses the collapse/synthesis the stage exists for; running the full chain on a small change pays "an extra synthesis step where the [model] can drift" for nothing:

| Your change | Run | Skip (per his own trigger tables) |
| --- | --- | --- |
| Fits one context window, already decided | `/implement` (or `/tdd`) directly | wayfinder; to-spec ("skip the spec — Often you should"); to-tickets ("you don't need this skill at all") |
| Spans several sessions, already decided | `/to-spec` → `/to-tickets` → `/implement` per ticket (or `/implement-spec` for the whole spec in one run) | wayfinder (the planning is already done) |
| Not yet decided / multi-session fog | `/wayfinder` → `/to-spec #<map_issue>` → `/to-tickets` → `/implement` | nothing — but note wayfinder is the "situational on-ramp"; most work starts at grilling |
| Plan lives only in the conversation | `/to-tickets` reads the thread directly ("no spec needed"), then dispatch manually | to-spec |

And because no edge is enforced (§7.4), whoever dispatches is the enforcer. The documented failure mode is AFK agents treating the spec's `ready-for-agent` label as a work order (§7.2) — the docs' own remedies: exclude the parent spec explicitly from the AFK agent's prompt, or remove the label after `/to-tickets` has run. The label marks an input, not a dispatch order.

### 7.6 How the "Main Flow" framing presents the chain

**Recommended default, not a mandatory sequence — "the route most work travels."** The canonical statement is the ask-matt router ([SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/ask-matt/SKILL.md)):

> "A **flow** is a path through the skills. **Most paths run along one main flow**, and two on-ramps merge onto it. **Everything else is standalone**, or a vocabulary layer that runs underneath."

> "**The main flow: idea → ship** — The route most work travels."

The main flow itself is branchy, not linear: step 3 branches on "is this a multi-session build?" — yes → `/to-spec` → `/to-tickets` → "`/implement` per ticket … **or** `/implement-spec` for the whole spec in one run"; no → "`/implement` right here, in the same context window." The hub presents the same object as one of six skill-set groupings: "**The Main Flow** — The idea→ship spine, in order" ([aihero.dev/skills](https://www.aihero.dev/skills)), and each skill's docs close with the same diagram (`grill-with-docs → to-spec → to-tickets → implement → code-review → retro`) plus explicit skip-paths. Nothing anywhere in the set frames the chain as compulsory: the README's stated enemy is exactly frameworks that "own the process … take away your control", and its counter-position is "small, easy to adapt, and composable".

*Two small hub/router discrepancies, flagged rather than smoothed over:* (i) the hub's "The Main Flow" link (`https://www.aihero.dev/the-main-flow-jnjkc`) returned **HTTP 404** on 2026-10-18 — the main-flow content lives in the ask-matt SKILL.md and the per-skill "Where it fits" sections, *which is where the framing above is anchored*, so no claim here rests on the dead page; (ii) ask-matt's intro says "**two** on-ramps merge onto it" while its own On-ramps section lists **three** (`/triage`, `/diagnosing-bugs`, `/wayfinder`) — an internal inconsistency in the router file.

### 7.7 v3 bottom line

The X-posted chain (§2.1) is real and consistently documented, but it is a **path, not a pipeline**: no edge is mechanically enforced, only the last skill (`implement`) even names its own successor in the file the agent loads, the two middle handoffs are carried entirely by human-facing docs ("then `/to-tickets`") plus one convention label that is documented as the set's most-reported misfire (`ready-for-agent` on the spec), and the weakest edge (to-tickets → implement) is the one where the docs most explicitly refuse to automate: "The skill stops at the artifact, and there is no auto-dispatch mode. Dispatch is manual." This sharpens, without contradicting, v2's finding (§3.6) that nothing in the repo mechanically enforces the *TDD* rules: nothing in it mechanically enforces the *chaining* either — by stated design. It also refines v2's §2 answer: his "The flow for big work should be …" is a real, repeated, normative recommendation, but its normativity lives entirely in prose addressed to the human — the skills only recommend, and the README celebrates that ("composable … Hack around with them"). Practical consequence: if you want the chain — or the TDD gate inside it — actually *enforced*, the mechanism has to come from outside this skill set (your own review gates, repo conventions, dispatch wrappers), because the only enforcer the set ships is you.

## Sources

**Primary — his repo (`mattpocock/skills`, retrieved 2026-10-18):**
- Direct verification (2026-10-18): tags `v1.0.0, v1.0.1, v1.1.0, v1.2.0, v1.2.2, v1.2.3, v1.3.0, v1.3.1` (plus `mattpocock-skills@1.0.0`) via `git ls-remote --tags`; `main` = `49dd158d`; skill directories under `skills/engineering/` via the GitHub contents API (including `wayfinder`, `to-spec`, `to-tickets`, `implement`, `implement-spec`, `tdd`, `code-review`, `triage`, `pr`, `retro`, `grill-with-docs`); `.github/workflows/` = `needs-info.yml`, `release.yml`, `triage-label.yml`
- Repo + README: https://github.com/mattpocock/skills
- Wayfinder skill/docs: https://github.com/mattpocock/skills/tree/main/skills/engineering/wayfinder · https://github.com/mattpocock/skills/blob/main/docs/engineering/wayfinder.md
- TDD skill/docs: https://github.com/mattpocock/skills/tree/main/skills/engineering/tdd · https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md
- to-spec / to-tickets / implement / implement-spec / code-review docs: https://github.com/mattpocock/skills/blob/main/docs/engineering/{to-spec,to-tickets,implement,implement-spec,code-review}.md
- Triage skill: https://github.com/mattpocock/skills/tree/main/skills/engineering/triage · CHANGELOG.md in-repo · PR #464 (wayfinder graduation)
- Raw SKILL.md files quoted in §7 (v3, fetched 2026-10-18, `main` = `49dd158d`): https://raw.githubusercontent.com/mattpocock/skills/main/skills/engineering/{wayfinder,to-spec,to-tickets,implement}/SKILL.md
- ask-matt router SKILL.md (main-flow framing, §7.6): https://github.com/mattpocock/skills/blob/main/skills/engineering/ask-matt/SKILL.md · raw: https://raw.githubusercontent.com/mattpocock/skills/main/skills/engineering/ask-matt/SKILL.md
- Triage-label vocabulary doc (`ready-for-agent` = "Fully specified, ready for an AFK agent"): https://github.com/mattpocock/skills/blob/main/docs/agents/triage-labels.md
- Sandcastle project: https://github.com/mattpocock/sandcastle

**Primary — AI Hero (aihero.dev):**
- Skills hub: https://www.aihero.dev/skills · Wayfinder page: https://www.aihero.dev/skills-wayfinder · TDD page: https://www.aihero.dev/skills-tdd (updated 2026-08-24)
- Skill pages quoted in §7 (verbatim twins of the repo docs pages; twin identity verified side-by-side 2026-10-18 for skills-wayfinder and skills-to-tickets, both `updatedAt` 2026-08-24): https://www.aihero.dev/skills-wayfinder · https://www.aihero.dev/skills-to-spec · https://www.aihero.dev/skills-to-tickets · https://www.aihero.dev/skills-implement
- Hub "The skill set" grouping "The Main Flow — The idea→ship spine, in order" (hub page); the hub's dedicated Main Flow link https://www.aihero.dev/the-main-flow-jnjkc returned HTTP 404 on 2026-10-18
- TDD lesson: https://www.aihero.dev/skill-test-driven-development-claude-code (updated 2026-02-10) · Tracer Bullets: https://www.aihero.dev/tracer-bullets (updated 2026-01-22)
- Skill changelogs: v1.1 https://www.aihero.dev/skills/skills-changelog-v1-1-wayfinder-to-spec-to-tickets-grilling-improvements (2026-07-08) · v1.3 https://www.aihero.dev/skills/skills-changelog-v13-implement-spec-pr-retro-and-glossary-md (2026-10-05)
- AI-coding dictionary: https://www.aihero.dev/ai-coding-dictionary/{afk,human-in-the-loop,spec,ticket}

**Primary — talks/interviews:**
- Fixing the PR Bottleneck — Matt Pocock, AI Hero: https://ai.engineer/talks/LlgiOCmFG_w-fixing-pr-bottleneck (YouTube LlgiOCmFG_w, 22:34, uploaded 2026-09-26)
- latent.space: The /wayfinder Skill: Navigating the "Fog of War" of Planning — https://www.latent.space/p/wayfinder-skill (2026-08-20)
- Full Walkthrough: Workflow for AI Coding — https://www.aietalks.com/talks/full-walkthrough-workflow-for-ai-coding (2026-04-24, 1:36:30)

**Secondary — X mirrors (X not directly reachable from this environment; fidelity caveat applies):**
- @mattpocockuk 2026-07-11 wayfinder-flow clarification: https://www.techtwitter.com/tweet/a436f193-d431-4dd6-aba4-c7a533d410dc · https://bittide.aicompass.dev/article/99dc5cd7-efc4-497d-ae98-a56e6801ca97
- @mattpocockuk 2026-09-09 ticket-sizing tip: https://www.unrollnow.com/status/2087111966854730148
- @mattpocockuk 2026-10-05 v1.3 announcement: https://nitter.cf/mattpocockuk/status/2107062474914550098
- Sandcastle "889 commits, none of them hand-coded": https://www.techtwitter.com/tweet/369cca2c-ff4b-4599-8843-447a766d4842

**Tertiary (located primaries only):** moderncreator.app (2026-07-08), daily.dev, contextstudios.ai "Pocock Workflow" (2026-09-07), github.com/mattpocock/skills issues #129/#589/#607/#746 (via tdd.md citations).

## Unverified / gaps

- **X post fidelity**: all X quotes come from third-party mirrors (techtwitter, bittide, unrollnow, nitter.cf); the 2026-07-11 post's tail ("…I've been doing that for non-coding stuff like course creation") is consistent across two mirrors but the original post was not read directly — all X-derived claims are flagged paraphrases (see claim table). No structural conclusion rests on X alone: the skills hub and repo docs independently corroborate the flow. The Sandcastle post's date is not shown by its mirror.
- **PR-bottleneck talk date**: page label ("AI Engineer Code 2025") vs. upload 2026-09-26 vs. internal evidence (pre-v1.3 skills) — unresolved; treated as mid-2026.
- **Tag-date mapping**: tag *names* are verified (`git ls-remote`); the dates attached to them (v1.1.0 ≈ 2026-07-08, v1.3.0 ≈ 2026-10-05) come from the AI Hero changelog pages, not tag timestamps.
- **Star count (~295k) and "889 commits"** were not independently re-counted; taken from GitHub UI and the mirror quote respectively.
- **Full text of `implement-spec` SKILL.md and `to-tickets` SKILL.md** was read via raw fetch during research but only the design behavior (task graph, worktrees, ready frontier, integration branch, closing code-review) is asserted here; quote-level fidelity guaranteed only for passages quoted above.
- Whether he *always* uses `implement-spec` (vs plain `implement`) for his own large changes is **inference** from the v1.3 changelog framing; he has not stated a personal preference between the two in any source found.

**v3 additions:**
- **Skill-file ↔ docs-twin divergence (edge 1):** the wayfinder SKILL.md never names `/to-spec` — the handoff-to-spec prescription exists only in the human-facing docs twin, the ask-matt router, and the trigger tables. Verified by reading the full raw SKILL.md (2026-10-18); the v2 note quoted only the docs twin on this point.
- **aihero skill-page twin identity** was verified side-by-side for `skills-wayfinder` and `skills-to-tickets` only (verbatim identical to the repo docs pages, both `updatedAt` 2026-08-24). `skills-to-spec` and `skills-implement` were not individually re-fetched; §7 quotes for those two stages are cited to the repo docs pages, which are primary sources in their own right.
- **ask-matt internal inconsistency:** its intro says "two on-ramps merge onto it" but its On-ramps section lists three (`/triage`, `/diagnosing-bugs`, `/wayfinder`). Noted in §7.6; unresolved (router-file bug, most likely).
- **Hub "The Main Flow" page 404:** `https://www.aihero.dev/the-main-flow-jnjkc` (linked from the skills hub) returned HTTP 404 on 2026-10-18, both as page and as `.md`. Main-flow framing is therefore cited from ask-matt SKILL.md + per-skill "Where it fits" sections.
- **v3 does not contradict v2.** Checked v2's per-stage claims against the raw files: §2.2's trigger-table characterizations, §4.1's "both implement and implement-spec end with code-review", and the §6 timeline all hold verbatim. One refinement: v2 quoted the to-spec trigger table only on its multi-session row; the same table's "fits one context window → implement: skip the spec" row (now quoted in §7.2) completes the picture.
