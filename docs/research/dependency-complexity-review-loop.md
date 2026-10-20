# Challenging an agent to measure dependency complexity — and reduce it without regressions

**Status:** Research note answering a standing question, not a change to the repo. **No source file, config, workflow or ticket was modified** — the scanner lives in `/tmp` and is reproduced verbatim in Appendix A, so every number in §4 can be re-derived.

**Measured:** the in-flight work that was uncommitted during this session landed as `19f6341` mid-way through writing, so §4 was **re-verified against that commit** and the numbers are unchanged (`git diff HEAD` empty; only these untracked research files differ). `19f6341` is the maintainer's own commit of pre-existing in-flight work (author and committer `MigukNamja`, no Pi attribution trailer); **this research committed nothing** and both artifacts of this note remain untracked (`?? docs/research/dependency-complexity-review-loop.{md,html}`). §4's integer counters (commit count, churn) advanced by one commit between the two runs and are reported at `19f6341`. Tree fingerprint — `HEAD=19f6341`, 2026-10-20T16:09Z, 130 commits / 1,123 files in history. Re-run Appendix B to confirm against whatever tree you are reading.

**Render:** `dependency-complexity-review-loop.html` is generated from this file (md2html) and is never edited by hand — regenerate it from the `.md` after any edit, and if the pair is ever committed, commit both together.

**Agent:** pi coding agent (colima sandbox), single driving session, read-only on the repository; advisor consulted on the plan (corrections folded into §6, §7) and on the completed draft (§0, §8). The follow-up prompt caused §0 to be added and §5, §8 to be rewritten; the measurement work of §2–§4 was unchanged by it.

**LLM:** `greenpt/deepseek-v4.1-flash-1017`, thinking level `medium` (`$PI_MODEL` / `$PI_REASONING_LEVEL`).

**Prompt (verbatim):** "My goal is to periodically challenge an agent to analyze the code base, assess the complexity of the code base, as measured by how many dependencies there are across modules or across files, give feedback on that, then figure out if there's any way to reduce that complexity without introducing bugs and of course maintaining the same functionality."

**Prompt (follow-up, verbatim):** "If there is a pie extension or a skill for any agent that can accomplish this, please prioritize that at the top of the research."

**Method:** primary sources fetched directly (tool documentation, the metric's originating paper as restated by its implementer, kcov, bats-core, the evolutionary-architecture authors' précis, GitHub Actions' trigger reference, pi's skills reference); an inventory of what already exists — installed skills read at their `SKILL.md`, pi packages found by npm-registry keyword search and read at their own published methodology/README/skill — recorded in §0; then the repository itself measured with one read-only script (function-level dependency graph, churn, logical coupling). Where a source could not be retrieved, this note says so rather than paraphrasing from memory — see §0.3 and §9.

---

## 0. The shelf first — what already exists (read this before §1)

**Short answer: three of the four things you asked for already ship, one of them is installed on this machine right now, and the only piece nobody sells is the measurement you actually named.** Concretely: `improve-codebase-architecture` (installed) already does the "analyse the codebase, render feedback, grill it into tickets" loop; `merciless-simplification` (one install command) already owns "reduce complexity while keeping behaviour identical" as a micro-ticket methodology; `@pickforge/pickcheck` (one install command, deterministic binary) is the closest existing thing to a complexity *gate* wired into the agent loop; and **cross-module dependency count for Bash is the gap** — which is the ~90-line prototype in Appendix A, not a new skill.

### 0.1 Coverage of your four requirements

| Your requirement | Covered today by | Status on this machine | Residual gap |
| --- | --- | --- | --- |
| challenge an agent to analyse the codebase | `improve-codebase-architecture` skill | **installed** at `~/.agents/skills/improve-codebase-architecture/` | its signal is friction, not a number |
| assess complexity as **dependency count across modules/files** | *nothing, for shell*; dependency-cruiser `--metrics` for JS/TS only; `pickcheck` measured to refuse `.sh` ("no grammar") | prototype (§4, Appendix A) | **real gap** — this is the only thing worth building |
| give feedback | `improve-codebase-architecture` (HTML report, before/after, strength badges); `pickcheck` (in-loop feedback, JS/TS only) | installed / 1 command | feedback on *shell* dependencies is absent from every option |
| reduce it without bugs, same functionality | `merciless-simplification` (CHARACTERIZE → TIDY → SIMPLIFY → VERIFY, approval gate) | 1 command (`pi install npm:…`, MIT, v1.0.7) | kcov for coverage proof (§7.1) |
| do it **periodically** | `merciless-simplification`'s threshold nudge + campaign; `pickcheck`'s stop-gate; Actions `schedule` for Layer A | — | none of them schedules itself on this repo |

### 0.2 The three candidates, read at the source

**(a) `improve-codebase-architecture` — already installed; it *is* the Layer B this note proposes in §5.**

Verified from `~/.agents/skills/improve-codebase-architecture/SKILL.md` (frontmatter `disable-model-invocation: true`): it walks back `git log --oneline` to find hot spots, reads `GLOSSARY.md` and `docs/adr/`, "spawn[s] a sub-agent to walk the codebase", applies the **deletion test**, then "Present candidates as an HTML report" into `$TMPDIR` with a before/after diagram and a `Strong` / `Worth exploring` / `Speculative` badge per candidate and a closing **Top recommendation**; then a "Grilling loop" via `grilling` + `domain-modeling`, offering an ADR when a candidate was rejected for a load-bearing reason.

That is the same shape as this note's §5 Layer B, arriving pre-built. Where it departs from your question: it produces *no numbers* (no coupling counts, no ratchet), it fails no build, and `disable-model-invocation` means **a human must ask for it** — so it is the right front-end for interpretation and the wrong thing to gate on.

**(b) `merciless-simplification` — the "reduce without breaking it" half, already written as a methodology.**

Published as a pi package (skill + micro extension), `merciless-simplification@1.0.7`, MIT, `pi install npm:merciless-simplification`, invoked as `/merciless-simplify`. Its Layer 2 campaign is ANALYZE → CLASSIFY → GENERATE micro-tickets with risk tiers → APPROVAL → EXECUTE (`ANALYSIS → CHARACTERIZE → TIDY → SIMPLIFY → VERIFY`) → COMMIT → MEASURE, with the stopping criterion "N consecutive tickets find no code smell with evidence (suggested: 3)". Verbatim, from `content/_index.md`:

> **CHARACTERIZE before restructuring untested code**: capture what the code actually does in tests first (success, failure, edge cases as observed) — then judge whether that behavior is desirable.

That is exactly the safety-net ordering §7.1 derives independently. Two of its standing rules matter more than its tactics:

> Lines of code and file counts are **never** a measure of success — adding lines (guard clauses, named intermediate variables, extracted functions) can reduce complexity.

> Metrics (CRAP score, mutation survival, architecture checks) are diagnostics, not gates — when a measure becomes a target it ceases to be a good measure.

Gaps for your ask, read off the **published extension source** (npm tarball `merciless-simplification-1.0.7.tgz`, `extensions/merciless-simplification.ts`):

- **No dependency metric** at all. "Architectural tests (dependency / layering rules)" appears only as an *expected result*, never as tooling.
- **The automatic nudge is raw file length** — `content.split("\n").length` against `MERCILESS_SIMPLIFY_COMPLEX_LINES ?? 300`, fired once per file per session on `edit`/`write`, and **non-blocking** (`ctx.ui.notify`, never a gate). That is precisely the metric the same package tells you not to trust, so on adoption it should be raised or ignored, and its **MEASURE** phase bounded by the structural metric of §5 instead.
- **The extension is a dispatch shim, not an analyser.** `merciless_simplify` does exactly one thing: `pi.sendUserMessage("/skill:merciless-simplification " + targets, { deliverAs: "followUp" })`. All methodology is prompt text.
- **It rebuilds the system prompt each run**: a `before_agent_start` handler returns `systemPrompt: event.systemPrompt + guideline`, where pi's own docs prefer "changing prompt sections, selected tools, or guidelines so Pi can append a transcript delta" (`docs/extensions.md`); a returned `systemPrompt` "replaces the whole prompt for that run". **Mechanism verified, cost not measured** — measure it before any global install:

  ```bash
  # per-session load, no settings change; compare the reported input tokens of the
  # first run against the same prompt with the extension absent
  pi -e npm:merciless-simplification
  ```

  If the delta is unacceptable, take only `skills/merciless-simplification/` (a directory of markdown — the entire methodology) and drop `extensions/`.

**(c) `@pickforge/pickcheck` — the closest thing to an actual gate, and the one that measurement ruled out for this repo.**

`@pickforge/pickcheck@0.15.0`, MIT: a Rust binary downloaded with SHA-256 verification, install that "keeps installation non-fatal when a release or network is unavailable". As a pi package (`pi install npm:@pickforge/pickcheck`) it "checks files after `edit` and `write` tool results", caps what it injects ("never injects more than 24 lines or 8 KiB"), and at agent-turn completion "queues up to three refactor follow-ups per session". Defaults: cognitive complexity 15, depth 4, 100 nonblank/non-comment lines, 6 parameters, 3 boolean operators. `pickcheck check --changed` lists at most 20 failing paths, and the stop hook "blocks completion until the changed functions pass".

Two limits make it a *partial* fit here. It is **per-function and intra-file** — it cannot see a dependency edge between `providerkeys.sh` and `envcheck.sh`. And its own skill says of unsupported languages:

> `UNVERIFIED path` means no grammar for that language: say so in your report, do not count by hand.

Two limits make it a *partial* fit here, and the first is now **measured, not assumed**: it is per-function and intra-file, so it cannot see a dependency edge between `providerkeys.sh` and `envcheck.sh` — and it **cannot see shell at all**:

```
$ npx --yes @pickforge/pickcheck@0.15.0 check bin/lib/envcheck.sh
UNVERIFIED bin/lib/envcheck.sh  no grammar for .sh
$ npx --yes @pickforge/pickcheck@0.15.0 check bin/lib/render.sh
UNVERIFIED bin/lib/render.sh  no grammar for .sh
```

Its skill is candid about what that means — "`UNVERIFIED path` means no grammar for that language: say so in your report, do not count by hand". Then the question that decides adoption is not "does it run" but "does it pass on **this** tree, today":

```
$ for f in $(git ls-files '*.mjs' '*.mts' | grep -v node_modules); do
    npx --yes @pickforge/pickcheck@0.15.0 check "$f"; done
FAIL .sandcastle/herdr-broker.mjs:174 buildResumeArgv   bool_ops  5 > 3
FAIL .sandcastle/herdr-broker.mjs:252 startHerdrBroker  lines     407 > 100
FAIL .sandcastle/herdr-broker.mjs:275 <anonymous>       lines     388 > 100
FAIL .sandcastle/herdr-ladder.mjs:83  startHerdrLadder  lines     169 > 100
FAIL .sandcastle/herdr-ladder.mjs:207 tick             cognitive 21 > 15
FAIL prototype/broker-channel/broker.mjs:102 <anonymous> cognitive 21 > 15
→ 31 files checked: 3 red, 0 UNVERIFIED
```

**Verdict: a candidate for `*.mjs`/`*.mts`, not adoptable as a gate today** — 3 of 31 tracked files already fail its defaults, and 2 of the 3 are **generated artifacts** (`.sandcastle/herdr-*.mjs` are rendered from `bin/lib/tpl/herdr-*.mjs.tpl`), with `prototype/` being throwaway code. That is a scoping lesson worth keeping: a gate that includes generated output gates code nobody writes, so the config must scope to sources (and template-scope the real violations) before it can be green on day one. On `bin/` it contributes nothing at all, because it cannot read shell.

### 0.3 What I could not verify (so it is not recommended)

- **skills.sh candidates were seen, not evaluated.** `npx skills find` lists `github/awesome-copilot@refactor-method-complexity-reduce` (10K installs), `trailofbits/skills@code-maturity-assessor` (7K), `wondelai/skills@software-design-philosophy` (5.9K), `tt-a1i/archify@archify` (163.8K). The one `SKILL.md` I tried to fetch 404'd; **install counts are not evidence of quality** and none of these is recommended on that basis.
- **pickcheck's Bash grammar: measured, and absent** (§0.2c) — `UNVERIFIED … no grammar for .sh`, so it is out for `bin/` and in for `*.mjs`/`*.mts` only.
- **The npm search was one query per keyword** (`keywords:pi-package` × complexity / architecture / metrics / dependencies), so packages not indexed under `pi-package` were not surfaced. `pi.dev/packages` is the human-facing gallery.
- **`merciless-simplification` was unpacked and read, not installed.** Its extension source and methodology were verified from the published tarball; its per-run system-prompt replacement and micro-ticket flow are unexercised here.

### 0.4 What §0 changes downstream

1. **§8 no longer proposes writing a review skill.** `improve-codebase-architecture` already is one; the deliverable shrinks to the measurement plus a thin glue rule ("Layer B reads the baseline diff before proposing anything").
2. **The Goodhart warning stops being my hedge and becomes the published position of a tool I am recommending** — which is a genuine tension with the ratchet in §5, resolved explicitly in §8.1: the ratchet fails only on *new* violations, never on absolute size, so it is a regression guard rather than a target.
3. **Adoption order flips.** §8 previously sequenced *build → measure → skill*. It now sequences *adopt what exists → run the one remaining compatibility check → build only the shell measurement*.
4. **`bug-hunter` is demoted from "the template" to "the template for the autonomous variant only"** (§5, §6): its value is dual-model corroboration + advisor challenge, not its phase list, which `improve-codebase-architecture` already supplies.

---

## 1. The answer in one page

**On the shelf first (§0):** don't build a skill, and don't build a measurement tool for anything but shell. One installed skill already runs the campaign, one install command adds the reduction discipline, one install command adds the gate — and the cross-module dependency count for Bash, the thing you actually named, is the part with no vendor.

1. **Measure dependencies deterministically, in the test suite, not in the agent's prose.** A dependency graph is a fact; "complexity" as an adjective is not. The agent's job is *interpretation and proposal*, never measurement.
2. **Gate on a ratchet, not on a target.** Record current violations in a baseline; fail only when a violation is *added*. Complexity may then only go down, without a bikeshed about absolute thresholds.
3. **The ratchet protects structure; it does not protect behaviour.** Regression safety for a refactor has to come from a behavioural net — golden/characterization fixtures first, coverage of the paths being moved second — and it has to land *before* the first structural change, not alongside it.
4. **Buy the JavaScript side, build the shell side.** `dependency-cruiser` does this job well for `.mjs`/`.mts` and ships a shrink-only baseline mode; it does not read shell at all. This repo is 2,855 lines of Bash across 13 modules and 24 Node test suites, so the shell half needs a small, *validated* scanner.
5. **In this repo the graph is already healthy; the complexity is depth, not coupling.** 13 modules, 33 functions, 15 module edges, **zero cycles**, and Martin's stability rule holds in both directions. What stands out is `bin/init-repo.sh`: **1,434 lines behind 4 functions (358 lines per function)** and 48 of the last 130 commits. The reduction target is therefore *the orchestrator's inline logic*, which is exactly what the map's phase-split tickets (#127–#131) already target — measured, not guessed.
6. **The periodic challenge is already built, twice.** `improve-codebase-architecture` (installed) runs the sweep → HTML report → grill → ticket loop, weighted by `git log` hot spots, so nothing needs writing there (§0.2a). `bug-hunter` is still the template for the *autonomous* variant — two independent models, merge, advisor challenge, offline commands run once, hand-off, never fixes inline — because that corroboration is what protects a complexity review from plausible advice that ignores an already-pinned constraint.

---

## 2. What is objectively measurable

### 2.1 Coupling (the thing the question names)

Martin's package metrics, as restated by dependency-cruiser's own documentation while implementing them (`doc/cli.md`, `--metrics`):

| Metric | Definition | Range |
| --- | --- | --- |
| **Ca** — afferent coupling | modules *outside* that depend on this one | ≥ 0 |
| **Ce** — efferent coupling | modules *inside* that depend on others | ≥ 0 |
| **I** — instability | `Ce / (Ca + Ce)` | 0 (maximally stable) → 1 (maximally unstable) |
| **A** — abstractness, **D** — distance from the main sequence | from the same paper; `A` and `D` need an "abstract class" notion that barely exists in Bash, so they are **not** used here | — |

dependency-cruiser states the mapping it chose explicitly: the metrics "substitute 'components' and 'classes' from Martin's book with 'folders' and 'modules'; the closest relatives, that work for most programming styles" — and cites *Agile Software Development: Principles, Patterns, and Practices* (ISBN 0-13-597444-5) as the source. The originating paper is Martin, *OO Design Quality Metrics: An Analysis of Dependencies* (1994).

The rule that makes `I` actionable is the **Stable Dependencies Principle**, quoted verbatim in the same doc: *"the instability of a folder should be larger than the folders it depends on"* — i.e. dependencies should point **toward** stability (low `I` to high `I`). Read backwards it is a trap, so state it as a plain sentence: *a module may depend on something more stable than itself, never on something less stable.*

### 2.2 Cycles

Both dependency-cruiser and skott detect them as a first-class concern (§3). A cycle is binary, cheap to compute, and impossible to dispute — the best kind of fitness function. This repo has none (§4).

### 2.3 Depth and cohesion (the thing that actually hurts here)

Coupling counts edges; it does not notice that one node holds a thousand lines of inline logic behind a four-function interface. The repo's own `codebase-design` vocabulary names this **depth** (behaviour per unit of interface) and supplies an operational test — *imagine deleting the module; if the complexity vanishes it was a pass-through, if it reappears across N callers it was earning its keep.* Its cheapest numeric proxies:

- **lines of code per function** (interface units per implementation),
- **lines per module** for the ordering,
- **top-level inline statements** in files that are supposed to be orchestrators.

### 2.4 Churn × coupling (interpretive, never gated)

Code Maat's *logical coupling* is "modules that tend to change together … a hidden, implicit dependency between them such that a change to one of them leads to a predictable change in the coupled module", with the churn analyses documented as *predictors* of defects rather than verdicts. Useful for *choosing* what to look at; unusable as a CI gate (it cannot be ratcheted, it is history-shaped, and raw churn favours big files). §4 reports it as a separate, clearly-labelled tier.

---

## 3. Tooling reality for *this* repo: buy one half, build the other

### 3.1 What off-the-shelf gets you

| Tool | Covers | What it gives | Verdict here |
| --- | --- | --- | --- |
| **dependency-cruiser** | `.js .cjs .mjs .jsx .ts .tsx .d.ts .cts .d.cts .mts .d.mts .vue .svelte` (its `--info` list) | rules (`forbidden`, `circular`, …), `--metrics` (Ca/Ce/I per module and folder), and `--baseline` with `--baseline-mode shrink-only` | **Buy** for the Node/TS half: the 24 test suites, the `.mts`/`.mjs` templates |
| **skott** | "JavaScript/TypeScript/Node.js project" | directed graph, circulars, unused files, unused npm deps | same half, overlapping; pick one |
| **Code Maat** | any VCS log | logical coupling, churn, ownership | optional, interpretive tier only |
| **kcov** | "compiled languages, Python and **Bash**" | line/branch **coverage**, lcov/cobertura/JSON | **buy** — the behavioural net for shell |
| **bats-core** | "TAP-compliant testing framework for Bash 3.2 or above" | shell-level tests | optional; this repo already tests shell through Node |
| *nothing* | shell **dependency graphs** | — | **build** a ~90-line scanner |

Neither dependency-cruiser nor skott reads shell: the extension list above is exhaustive for the former, and the latter's charter is JS/TS/Node. `shellcheck` (not installed in this sandbox) analyses *single files*, not the graph between them.

### 3.2 Three ways a shell graph scanner lies — all three observed live here

These are not hypotheticals; each was produced by a scan of this repository during this research, and each is a fixture the scanner must pass before its output may gate anything.

**(a) Comment false positives.** A first, coarse regex for `lib/*.sh` mentions reported three edges that do not exist:

```
clean.sh        mentions bin/lib/dockerignore.sh  → line 38, a doc comment ("…semantics of ensure_dockerignore in bin/lib/dockerignore.sh…")
envexample.sh   mentions bin/lib/providerkeys.sh  → line 24, a comment naming the rule's owner
secretgate.sh   mentions pk_parse                 → line 48, a comment ("…pk_parse re-run on the copy, per spec §4.2…")
```

Every one would have inflated `Ce`, deflated `I`, and invented architectural advice. Comment stripping is therefore not an optimisation — it is a correctness requirement.

**(b) Idiom false negatives.** Restricting the scan to one spelling of `source` silently dropped five real edges, because the repo uses two:

```bash
# bin/init-repo.sh (installer)          → $SCRIPT_DIR-relative
source "$SCRIPT_DIR/lib/envcheck.sh"

# bin/tui.sh, bin/afk.sh (launchers)    → repo-root relative, with a line continuation
source bin/lib/envcheck.sh \
```

A scanner that knows one idiom understates the graph *and* looks clean while doing it.

**(c) Cross-module function calls that no file-level edge records.** `bin/lib/providerkeys.sh:179` calls `env_var_ref_name`, which is defined in `bin/lib/envcheck.sh:1-126` — but `providerkeys.sh` never sources `envcheck.sh`; the installer sources both, so the call resolves at runtime. A file-level `source` graph sees **providerkeys as a leaf**. Function-level resolution sees the truth:

```
providerkeys  Ca=1  Ce=1  I=0.50  depends-on: envcheck
```

This is the single most important lesson in the note: **the unit of measurement changes the answer.** For shell, the honest unit is the *function*, resolved through the module that defines it, with the prefix convention (`pk_`, `env_`, `cln_`, `img_`, …) doing the namespace job.

### 3.3 Consequence: validate the scanner before trusting it

A scanner whose precision and recall are unknown must never become a gate. The three hazards above become a **ground-truth corpus** — small fixtures where the correct answer is known by construction:

| Fixture | Correct classification |
| --- | --- |
| a module that *names* another only in a doc comment | no edge |
| `source bin/lib/x.sh` and `source "$SCRIPT_DIR/lib/x.sh"` | both are edges |
| a module calling another module's prefixed function without sourcing it | an edge, at function level |
| a function name that collides across modules | scanner must fail loudly, not guess |

Done when the corpus is green; only then does the scanner's output feed a fitness function.

---

## 4. This repository, measured (commit `19f6341`, 2026-10-20)

One script, read-only, function-level resolution, comments stripped (Appendix A). Treat the integers as *this snapshot*; the shapes are the durable finding.

### 4.1 Module graph

| module | LOC | fns | LOC/fn | Ca | Ce | I | depends on |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `envcheck` | 126 | 6 | **21** | 4 | 0 | 0.00 | — |
| `imagebuild` | 75 | 5 | **15** | 3 | 0 | 0.00 | — |
| `clean` | 66 | 2 | 33 | 1 | 0 | 0.00 | — |
| `dockerignore` | 35 | 1 | 35 | 1 | 0 | 0.00 | — |
| `envexample` | 105 | 2 | 52 | 1 | 0 | 0.00 | — |
| `herdrrelease` | 32 | 1 | 32 | 1 | 0 | 0.00 | — |
| `providerkeys` | **569** | 8 | **71** | 1 | 1 | **0.50** | envcheck |
| `render` | 61 | 1 | 61 | 1 | 0 | 0.00 | — |
| `secretgate` | 60 | 2 | 30 | 1 | 0 | 0.00 | — |
| `statsize` | 25 | 1 | 25 | 1 | 0 | 0.00 | — |
| `afk` | 143 | 0 | — | 0 | 2 | 1.00 | envcheck, imagebuild |
| `init-repo` | **1434** | **4** | **358** | 0 | 9 | **1.00** | clean, dockerignore, envcheck, envexample, imagebuild, providerkeys, render, secretgate, statsize |
| `tui` | 124 | 0 | — | 0 | 3 | 1.00 | envcheck, herdrrelease, imagebuild |

`nodes=13 · functions=33 · module-edges=15 · total_loc=2855 · cycles: none`

**Reading it:**

- **SDP holds in both directions.** `init-repo` (I=1.00) depends only on I=0.00 leaves; `providerkeys` (I=0.50) depends on `envcheck` (I=0.00). Dependencies point toward stability. There is nothing to "fix" in the coupling structure — which is worth knowing precisely because the intuition said otherwise.
- **The graph is shallow and wide where it should be.** The orchestrator's fan-out of 9 is its job (sequencing), and its fan-in of 0 says nothing depends on it — the correct shape for an entry point.
- **The outlier is depth, not edges.** `init-repo` carries 1,434 lines behind 4 functions; `imagebuild` and `envcheck` carry 75/5 and 126/6. A metric that only counted edges would call this codebase uniformly healthy.

### 4.2 Churn and logical coupling (interpretive tier — not a gate)

130 commits analysed, 1,123 distinct files touched:

| revisions | file | churn/KLOC |
| --- | --- | --- |
| **48** | `bin/init-repo.sh` | **33.5** |
| 17 | `README.md` | — |
| 16 | `GLOSSARY.md` | — |
| 15 | `.sandcastle/tui.mts` (generated) | — |
| 9 | `test/keygate.test.mjs` · `bin/afk.sh` (churn/KLOC **62.9** — the launcher churns harder per line than the installer) | — |

Logical coupling, selected from the ≥50% / ≥5-shared-revision list:

```
 89%  8 shared  bin/lib/tpl/tui.mts.tpl          <-> test/fixtures/templates/tui.mts.golden
100%  7 shared  bin/init-repo.sh                 <-> bin/lib/providerkeys.sh
100%  6 shared  bin/lib/tpl/herdr-broker.mjs.tpl <-> test/fixtures/templates/herdr-broker.mjs.golden
100%  5 shared  bin/lib/envcheck.sh              <-> test/envcheck.test.mjs
```

**Read the percentages carefully.** The scanner defines coupling as `shared / revisions-of-the-less-changed-file`, which is why 100% is common and why the number must be read with the absolute revision count beside it: the three `herdr-broker` artifacts co-change *because they are one artifact rendered three ways*, and 100% of `providerkeys.sh`'s seven revisions arrived alongside `init-repo.sh` — a young module that has never yet changed alone. Neither pattern is a defect; both are the interpretive tier doing its job.

Two of these couplings are *by design* (template ↔ golden ↔ generated artifact: they must change together, or the goldens are stale). One is a signal: **`init-repo.sh` ↔ `providerkeys.sh`, 100%, all 7 of `providerkeys`' revisions.** The installer's key-gate block and the parse module move as a unit — which is exactly why the map's decision (#103) orders the key-gate phase **last**, after #125 and #126 settle its content. The measurement corroborates the plan rather than overturning it.

Churn alone is a weak signal: 47 revisions on the largest, most central file is close to what its role predicts. It earns its place only *combined* with low depth (`LOC/fn` of 358).

---

## 5. The loop: two layers, in this order

### Layer A — deterministic fitness functions (no agent, no network, in `npm test`)

Proposed set, deliberately small (each must be *unfalsifiable by taste*):

| # | Fitness function | Fails when |
| --- | --- | --- |
| A1 | no cycles in the module graph | any cycle appears |
| A2 | fan-out budget per module | a module's `Ce` exceeds its recorded budget |
| A3 | depth budget | a module's `LOC/fn` exceeds its recorded budget |
| A4 | undeclared cross-module use | a module uses another module's prefixed function without a declared edge |

A2/A3 are budgets *derived from today's numbers* (`init-repo` 9 / 358, `providerkeys` 1 / 71, leaves 0 / ≤ 61), so they start green. A4 is the rule that would have caught hazard (c) automatically.

**The ratchet.** dependency-cruiser names the mechanism and ships it: `--baseline` records current violations, and

> `"shrink-only": makes --baseline only _remove_ existing violations, and not add any new ones.`

That is the whole idea in one flag, and it is the right default for a codebase that cannot be made clean in one go: the *trend* becomes the gate, and deleting a violation is always allowed. For the shell scanner, mirror the semantics against a committed baseline file — never invent absolute thresholds.

### Layer B — the agent's periodic challenge (interpretation only)

The agent reads Layer A's report plus the interpretive tier and produces: what got worse, which reduction is worth its risk, and **which behavioural test must go red first** for each proposal. It does not measure, and it does not edit during the review.

**Layer B already exists as an installed skill.** `improve-codebase-architecture` (§0.2a) is exactly this loop — `git log` hot spots, sub-agent sweep, deletion test, HTML report with before/after and strength badges, then grilling into tickets — so the only thing to add is the one line that makes it quantitative: *read the baseline diff before proposing anything, and cite the metric each proposal moves.*

Where that skill is **human-invoked and qualitative**, `bug-hunter` remains the template for the **autonomous** variant, and the fit is close: two independent models sweep, a merge agent dedups, the advisor challenges (severities, dependency edges, misreads), the repo's own offline commands are run **once**, and the run ends in a hand-off to tickets — "never fixes inline, never commits". A complexity run swaps "find bugs" for "explain the ratchet diff and propose reductions" and keeps everything else: independent corroboration, advisor challenge, tickets instead of patches.

Why two models rather than one: the failure mode of a complexity review is *plausible architecture advice that ignores a constraint the repo already pinned* (ADR-0002's refuse-don't-warn gate; the byte-identical rendered artifacts). Corroboration plus an advisor challenge is the cheapest available filter, and this repo already runs it for bugs.

### Why the split matters

An agent asked to "assess complexity" will produce prose that cannot be diffed, ratcheted, or argued with. An agent asked to *explain a fixed report* is checkable: the report is a fact, the explanation can be wrong and be corrected. Measurement in code, judgement in the agent, decisions in tickets.

---

## 6. Cadence: what "periodically" can actually mean here

| Option | Mechanics | Verified constraints |
| --- | --- | --- |
| **GitHub Actions `schedule`** | `on: schedule: - cron: "…"` (POSIX cron, UTC by default) | "Scheduled workflows will only run on the default branch"; "In a public repository, scheduled workflows are automatically disabled when no repository activity has occurred in 60 days"; runs can be dropped at the top of the hour, so pick an off-peak minute |
| **Human-invoked skill** (`/complexity-review`) | same phases as `bug-hunter`, run when the user asks | no CI minutes, no 60-day decay, no default-branch caveat — and the decision to act stays human |
| Commit-triggered on a path filter | `on: push: paths: [bin/**, test/**]` | catches drift at the moment it is introduced, but only where a PR exists |

The repo's CI precedent is a *single* workflow with a checksum-pinned tool and a hard PR failure (`.github/workflows/secret-scan.yml`). A complexity workflow should follow that shape — and, per §5, should run **Layer A only** (deterministic, cheap) on PRs, leaving the agent-driven Layer B to a monthly schedule or an on-demand run. Note the middle row is already satisfied: `improve-codebase-architecture` is `disable-model-invocation: true` (§0.2a), so "human-invoked skill" costs nothing to adopt — only the workflow is new. Agent judgement must never be a required check.

---

## 7. Reducing complexity without introducing bugs

### 7.1 Prerequisite ordering (the advisor's correction, adopted)

The ratchet and the refactor are not a pair; they are separated by a safety net. In order:

1. **Executable harness** — the repo's own #109: the installer aborts on every run, and its regression test "wrongly pins the bug by grepping source instead of executing the installer". Nothing structural should move while the only whole-system coverage is textual.
2. **Behavioural net on the paths being moved** — golden/characterization fixtures (the repo already has `test/fixtures/templates/*.golden` and `templategolden.test.mjs`) plus **kcov** coverage over the shell being touched, so "same code executed" becomes checkable rather than assumed.
3. **Ratchet baselined** — A1–A4 green at today's numbers, shrink-only.
4. **Only then** structural proposals, one seam per ticket.

Coverage is the piece that was missing from the first draft of this note: the ratchet guards *structure*, kcov guards *execution*, goldens guard *output*. None of the three alone protects a refactor.

### 7.2 The ranked playbook (lowest risk first), instantiated for this repo

| # | Move | Repo instance | Why it is safe(r) |
| --- | --- | --- | --- |
| 1 | **Move-only extraction behind a byte-identical golden** | the five phase modules (#127–#131) | output diffing catches every semantic slip; the seam is a function boundary |
| 2 | **Collapse a duplicate mechanism** | `Dockerfile.afk` assembled by inline `sed`+`awk`+`grep` while the interactive Dockerfile goes through `render_template` (#127 already bundles this) | deleting a mechanism removes a whole class of divergence, and the golden proves equivalence |
| 3 | **Single-source a rule across adapters** | "one rule, three adapters" → module-owned 0600 + key agreement (#126) | fewer *conceptual* dependencies even though the edge count barely moves |
| 4 | **Replace structural tests with executable ones** | the grep-based regression tests (#109's lesson): several of the 24 suites pin the installer's *source text*, while `test/argparse.test.mjs` is the one that **executes** it | a test that pins text is not a safety net, it is a second implementation to maintain |
| 5 | **Deepen: shrink the interface, not the file count** | 4 functions behind 1,434 lines is the wrong shape in the other direction | the deletion test, not the LOC target, decides |

### 7.3 Anti-moves

- **Splitting for the metric.** A module split that adds an edge to reduce `LOC/fn` on paper is a net loss; the deletion test from `codebase-design` is the veto.
- **Inventing seams with one adapter.** "One adapter means a hypothetical seam. Two adapters means a real one." Nothing in a dependency report changes that.
- **Gating on churn, or on agent prose.** Interpretive tier and Layer B are advisory by construction.
- **Refactoring while the harness is red.** #109 is the named blocker for exactly this reason.

---

## 8. Concrete proposal for this repo (ticket-shaped, not implemented)

Revised after §0: the plan now **adopts before it builds**, and builds exactly one thing.

### 8.1 Reconciling the ratchet with "metrics are diagnostics, not gates"

`merciless-simplification` — a tool recommended in §0.2b — says plainly that "metrics … are diagnostics, not gates — when a measure becomes a target it ceases to be a good measure." The §5 ratchet is not an exception, and the difference is worth stating because it is the whole design:

| | Target (what Goodhart warns about) | Regression guard (what A1–A4 are) |
| --- | --- | --- |
| Failure condition | a size/number is *above* a chosen threshold | a *new* violation appears that is not in the baseline |
| Direction of change | push the number down | never let it rise; lowering is always allowed |
| Response to a plateau | churn the code until the number moves | nothing — stop, per the "3 consecutive no-smell" criterion |
| Who can trip it | the agent, by refactoring to satisfy a number | a reviewer, by merging a new edge |

Shrink-only semantics are what makes this a guard: a baseline that only ever *removes* violations gives no reward for cosmetic change and no penalty for standing still. The moment anyone proposes an absolute budget ("`init-repo.sh` must be under 500 lines"), Goodhart applies and the plan should be rejected.

### 8.2 Ordered plan

Adoption steps are **zero-build**; only step 3 writes code.

1. **Adopt the campaign front-end — a human action, not an agent one.** `improve-codebase-architecture` is already installed but `disable-model-invocation: true`, so an agent cannot select it (`docs/skills.md`: "manually entered `/skill:name` commands still work"). This step is therefore a runbook for the human, not work the agent can do:

   **Preconditions:** a pi session started in `~/workspace`; **#109 closed** (#7.1 — no structural proposals while the installer harness is red); the skill discovered (it is, at `~/.agents/skills/`).

   ```bash
   /skill:improve-codebase-architecture
   ```

   Then, when it asks what to explore, paste the Layer A report so the sweep starts from facts rather than impressions:

   ```bash
   python3 /tmp/measure.py            # or the real scanner once step 3 lands
   ```

   **Success signal:** a path printed under `$TMPDIR` or `/tmp` named `architecture-review-<timestamp>.html`, opening to a report with per-candidate before/after diagrams, a `Strong`/`Worth exploring`/`Speculative` badge, and a **Top recommendation** section. **Paste back:** that path plus the Top recommendation paragraph, so the next turn can grill it. Nothing to write, nothing to install.
2. **Settle the two compatibility claims.** `pickcheck` was run in this session: **no Bash grammar** (§0.2c) and **3 of 31 tracked `.mjs`/`.mts` files already red** on its defaults, so it stays a candidate for the JS half and needs a source-scoped config (excluding generated `.sandcastle/*.mjs` or fixing their templates, and `prototype/`) before it could ever gate. The remaining claim is `merciless-simplification`'s prompt cost — load it per-session and measure (§0.2b); if unacceptable, take only its markdown methodology.
3. **Build the gap: the shell measurement.** `test/complexity.test.mjs` + `bin/lib/graphscan.sh` (house precedent: `parameterize.awk`) — scanner, the §3.3 ground-truth corpus, A1–A4 against a committed `.complexity-baseline.json` with shrink-only semantics. Red first: the corpus fixtures fail against a naive scanner — those three hazards *are* the failing tests.
4. **Buy the JS/TS half.** `dependency-cruiser` with `.dependency-cruiser.cjs` (`no-circular`, fan-out budgets) and `--baseline` + `--baseline-mode shrink-only`. Do not extend the shell scanner to cover `.mjs`/`.mts`; that is the one place off-the-shelf is strictly better.
5. **kcov in the harness ticket**, driven by the existing Node suites, reported (not gated) at first. This is what makes any reduction's "same functionality" claim checkable.
6. **Optional monthly workflow** running only Layer A on the default branch, off the hour, with the 60-day auto-disable caveat recorded in its header comment.

Sequencing: **1 → 2 → 3 → 4/5 → 6**, with step 1's constraint (#109) and step 3's corpus both green before anything gates. Dropped from the first draft of this note: the `complexity-review` skill (§0.4).

---

## 9. Limits, and what this note could not verify

- **The Martin 1994 paper itself was not machine-readable from this sandbox** (`objectmentor.com` returned an 83-byte stub; the `cin.ufpe.br` mirror returned HTTP 403). The `Ca`/`Ce`/`I` definitions here are quoted from dependency-cruiser's documentation, which restates them and cites both the paper and the book; `A` and `D` are described only by name. Treat the formulas as verified against an implementing tool, not against the paper's own text.
- **`madge`'s README did not fetch** (404 at the URL tried); it is therefore not described, rather than described from memory.
- **The scanner in Appendix A is a prototype, not the deliverable.** It strips comments line-wise and resolves prefix-namespaced functions; it does not parse heredocs, `eval`, or dynamically constructed `source` paths. Its measured precision is unknown — that is the point of §3.3.
- **Metric gaming is real (Goodhart).** A shrink-only baseline converts "hit a number" into "never add a violation", which helps, but `Ce` can still be reduced by inlining logic into one file. A3 (`LOC/fn`) is the counterweight; keep both.
- **Coupling ≠ complexity, and `I` is a heuristic.** The measurement in §4 says the *structure* is fine and the *depth* is not; it cannot say whether 1,434 lines behind 4 functions is wrong for this program — only that it is the outlier worth a human decision.
- **No mature mutation-testing tool exists for Bash.** Coverage plus golden fixtures is the honest ceiling; do not claim more.
- **`pickcheck`'s Bash support was measured and is absent** (§0.2c): `UNVERIFIED … no grammar for .sh`. Its `*.mjs`/`*.mts` pass is likewise measured — 3 of 31 tracked files red on the **default** thresholds with no `.pickcheck.json`; a configured run would produce different results, so the verdict is "candidate, needs source scoping", not "fails".
- **`merciless-simplification` was unpacked and read, not installed** (§0.2b). Its extension source and methodology are quoted from the published tarball; the per-run system-prompt replacement it performs is **verified as a mechanism but its token cost is unmeasured**, which is why §8.2 makes measuring it the remaining step rather than asserting it is cheap.
- **The skills.sh ecosystem was searched, not evaluated** (§0.3). Results are listed with install counts and no recommendation; install counts measure popularity, not correctness.
- **Reading a package's README is not running it.** `merciless-simplification` and `pickcheck` are described from their own published sources (repo `content/_index.md`, package README, shipped `SKILL.md`); neither was installed or exercised in this session.
- **The numbers are a point-in-time snapshot** (130 commits, `19f6341`). They are reproducible from Appendix A, and should be re-measured rather than quoted once the phase-split tickets land.

---

## 10. Sources

| Claim | Source (primary) |
| --- | --- |
| Ca / Ce / I definitions, `--metrics`, mapping of "components/classes" → "folders/modules", SDP wording | dependency-cruiser `doc/cli.md` — https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md |
| `circular` rule, `forbidden` rules | dependency-cruiser `doc/rules-reference.md` — https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md |
| `--baseline`, `--baseline-mode shrink-only`, `--ignore-known` | same `doc/cli.md` |
| Supported file extensions (no shell) | same `doc/cli.md`, `--info` output |
| JS/TS graph, circulars, unused files | skott — https://github.com/antoine-coulon/skott |
| Logical coupling / churn definitions | Code Maat — https://github.com/adamtornhill/code-maat |
| "an objective integrity assessment of some architectural characteristic(s)" | *Building Evolutionary Architectures* précis — https://evolutionaryarchitecture.com/precis.html |
| Bash coverage | kcov — https://github.com/SimonKagstrom/kcov |
| Bash test framework | bats-core — https://github.com/bats-core/bats-core |
| `schedule` cron, default-branch-only, 60-day auto-disable, top-of-hour drops | GitHub Actions trigger reference — https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows |
| Skills discovery/loading | pi `docs/skills.md` — `/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/docs/skills.md` |
| Deep modules, depth, seam, deletion test, one-vs-two adapters | in-repo `codebase-design` skill — `~/.agents/skills/codebase-design/SKILL.md` |
| Periodic-challenge template (dual model, advisor challenge, hand-off, never fixes) | in-repo `bug-hunter` skill — `~/.agents/skills/bug-hunter/SKILL.md` |
| Installer abort + grep-pinned regression test | issue #109, `MigukNamja/run-pi-in-colima` |
| Qualitative deepening review loop: git-log hot spots, sub-agent sweep, deletion test, HTML report with strength badges, grilling loop, ADR offer | local skill — `~/.agents/skills/improve-codebase-architecture/SKILL.md` |
| Micro-ticket reduction methodology, CHARACTERIZE-before-restructure, "lines of code … never a measure of success", "metrics are diagnostics, not gates", CRAP formula | `merciless-simplification` — https://github.com/mfenderov/merciless-simplification (`content/_index.md`, the published methodology) and `skills/merciless-simplification/SKILL.md`; version 1.0.7, MIT, from npm registry metadata |
| Per-function complexity gate, after-edit/stop-hook wiring, defaults (cognitive 15 / depth 4 / 100 lines / 6 params / 3 boolean ops), feedback caps, `check --changed`, `UNVERIFIED` on missing grammar | `@pickforge/pickcheck` — https://github.com/pickforge/pickforge-platform/tree/main/packages/pickcheck (README + `skills/pickcheck/SKILL.md`); version 0.15.0, MIT |
| **No Bash grammar** (`UNVERIFIED … no grammar for .sh`) | measured in this session with `npx --yes @pickforge/pickcheck@0.15.0 check bin/lib/envcheck.sh` / `bin/lib/render.sh` |
| **Day-one red on 3 of 31 tracked `.mjs`/`.mts` files** (lines/cognitive/bool_ops), 2 of the 3 generated from `bin/lib/tpl/` templates | measured in this session by looping `pickcheck check` over `git ls-files '*.mjs' '*.mts'`; output reproduced in §0.2c |
| `/skill:name` still works for `disable-model-invocation: true` skills; `~/.agents/skills/` discovery | pi `docs/skills.md` — `/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/docs/skills.md` |
| `before_agent_start` semantics, `systemPrompt` replacing the whole prompt for a run, "prefer … guidelines so Pi can append a transcript delta" | pi `docs/extensions.md` — `/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/docs/extensions.md` |
| The published extension source quoted in §0.2b (300-line nudge, `ui.notify`, `sendUserMessage` shim) | `npm pack merciless-simplification` → `package/extensions/merciless-simplification.ts`, v1.0.7 |
| Package discovery (`pi-package` keyword, pi.dev gallery, `pi install npm:…`) | pi `docs/packages.md` — `/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/docs/packages.md` |
| Third-party skill discovery and install counts | `npx skills find` against https://skills.sh/ (results recorded in §0.3, none recommended) |
| npm package metadata and keyword search | `https://registry.npmjs.org/-/v1/search?text=keywords:pi-package+…` and `https://registry.npmjs.org/<pkg>/latest` |

---

## Appendix A — the scan (verbatim, `/tmp/measure.py`)

```python
#!/usr/bin/env python3
"""Read-only dependency/churn measurement for a bash-module repo.

Usage: python3 measure.py [REPO_ROOT]
Units: nodes = shell files with a known prefix convention; edges = (a) cross-module
function calls resolved through the defining module, (b) explicit `source` lines.
Comments are stripped line-wise before scanning (limits stated in the note).
"""
import re, sys, glob, os, subprocess, collections, itertools

root = sys.argv[1] if len(sys.argv) > 1 else "."
os.chdir(root)

files = {"init-repo": "bin/init-repo.sh", "tui": "bin/tui.sh", "afk": "bin/afk.sh"}
files.update({os.path.basename(p)[:-3]: p for p in glob.glob("bin/lib/*.sh")})

def code(path):
    out = []
    for ln in open(path, encoding="utf-8"):
        if ln.lstrip().startswith("#"):
            continue
        out.append(re.sub(r"\s+#.*$", "", ln))
    return "".join(out)

body = {m: code(p) for m, p in files.items()}
defs = {m: set(re.findall(r"^([a-z][a-z0-9]*_[a-z0-9_]+)\s*\(\)", c, re.M)) for m, c in body.items()}
owner = {fn: m for m, fns in defs.items() for fn in fns}

edges = collections.defaultdict(set)
for m, c in body.items():
    for fn in set(re.findall(r"\b([a-z][a-z0-9]*_[a-z0-9_]+)\b", c)):
        o = owner.get(fn)
        if o and o != m:
            edges[m].add(o)
    for tgt in re.findall(r"^[^#\n]*\bsource\s+\"?[^\s\"]*/lib/([a-z]+)\.sh", c, re.M):
        if tgt in files and tgt != m:
            edges[m].add(tgt)

ca = {m: 0 for m in files}
ce = {m: len(edges.get(m, ())) for m in files}
for m, bs in edges.items():
    for b in bs:
        ca[b] += 1

loc = {m: sum(1 for _ in open(p, encoding="utf-8")) for m, p in files.items()}
print("## module table (function-level graph)")
print(f"{'module':16}{'LOC':>6}{'fns':>5}{'LOC/fn':>8}{'Ca':>4}{'Ce':>4}{'I':>7}  depends-on")
for m in sorted(files, key=lambda x: (-ca[x], x)):
    t = ca[m] + ce[m]
    i = f"{ce[m]/t:.2f}" if t else "-"
    depth = f"{loc[m]/len(defs[m]):.0f}" if defs[m] else "-"
    print(f"{m:16}{loc[m]:>6}{len(defs[m]):>5}{depth:>8}{ca[m]:>4}{ce[m]:>4}{i:>7}  {','.join(sorted(edges.get(m, ()))) or '-'}")
print(f"\nnodes={len(files)} functions={sum(len(v) for v in defs.values())} module-edges={sum(ce.values())} "
      f"total_loc={sum(loc.values())}")
cyc = sorted({tuple(sorted((a, b))) for a, bs in edges.items() for b in bs if a in edges.get(b, ())})
print("cycles:", cyc or "none")

print("\n## churn + logical coupling (last 300 commits)")
out = subprocess.run(["git", "log", "--all", "--no-merges", "--pretty=format:--%h--", "--name-only", "-n", "300"],
                     capture_output=True, text=True).stdout
commits, cur = [], []
for ln in out.splitlines():
    if ln.startswith("--") and ln.endswith("--"):
        if cur: commits.append(cur)
        cur = []
    elif ln.strip():
        cur.append(ln.strip())
if cur: commits.append(cur)
revs = collections.Counter(f for c in commits for f in set(c))
print(f"commits={len(commits)} distinct_files={len(revs)}")
for f, n in revs.most_common(6):
    kloc = (loc.get(os.path.basename(f)[:-3], 0) / 1000) if f.startswith("bin/") else 0
    extra = f"  churn/KLOC={n/kloc:.1f}" if kloc else ""
    print(f"  {n:>3} revs  {f}{extra}")
pair = collections.Counter()
for c in commits:
    s = sorted(set(c))
    if len(s) > 30: continue
    for a, b in itertools.combinations(s, 2): pair[(a, b)] += 1
rows = [(a, b, n, round(100*n/min(revs[a], revs[b]))) for (a, b), n in pair.items() if n >= 5]
print("logical coupling >=50%, >=5 shared revs:")
for a, b, n, p in sorted(rows, key=lambda r: -r[3])[:8]:
    print(f"  {p:>3}%  {n:>2} shared  {a} <-> {b}")
```

## Appendix B — reproducing §4

```sh
cd /path/to/run-pi-in-colima
python3 /tmp/measure.py .        # append the Appendix A listing to /tmp/measure.py first
```

Expected on `19f6341` (and identical on the pre-commit working tree measured first): `nodes=13 functions=33 module-edges=15 total_loc=2855 cycles: none`, `init-repo` at `1434` lines / `4` functions / `I=1.00`, `providerkeys` at `I=0.50` depending on `envcheck`; history at that commit is `commits=130 distinct_files=1123`, `48 revs bin/init-repo.sh churn/KLOC=33.5`. On a different tree the integers will drift; the *shapes* to look for are one high-`Ce` entry point, one mid-`I` module, and everything else at `I=0.00`.

The three hazard checks of §3.2, individually:

```sh
# (a) false positive: prose mention, no import
grep -n "dockerignore.sh" bin/lib/clean.sh
# (b) false negative: two source idioms
grep -rn "^\s*source " bin/*.sh bin/lib/*.sh
# (c) function-level edge invisible at file level
grep -n "env_var_ref_name" bin/lib/providerkeys.sh; grep -rn "source.*envcheck" bin/lib/providerkeys.sh || echo "not sourced"
```
