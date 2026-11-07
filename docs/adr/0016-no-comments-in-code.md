# ADR-0016: No comments in code

Date: 2026-11-01
Status: accepted
Supersedes: none
Related: #277 (this ADR), #278 (phase-2 strip + allowlist), #275 (experiment tooling defects), #273 (token-pruning experiment), #152 (single-list lesson)

## Context

Code comments in this repo are written for the model that reads the diff, not
for the human who maintains the file: they restate commit messages, they rot
out of sync with the code they annotate, and they consume tokens on every
read. The #273/#275 experiment measured the cost and found the tooling class
workable — but also found that a stripper that rewrites files is where the
real risk lives (phantom lines, string-content rewrites, semantic breakage
from stripped directives).

The durable fix is not cleanup; it is **not creating comments**. That needs
two mechanisms, because agents don't always listen:

1. **Soft**: instructions to the agent (AGENTS.md), so well-behaved sessions
   simply never write comments.
2. **Hard**: a deterministic, local, token-free gate that blocks banned
   comments at commit time regardless of what the agent believes.

## Decision

**The policy.** Code files carry no comments. Kept forms:

- JSDoc `/** ... */` blocks — API documentation, including the test files'
  `Seam:` headers (which migrate from `// Seam:` to `/** Seam: */` as files
  are touched).
- Shebangs (`#!` on line 1 of sh/js/py/awk).
- Dockerfile parser directives (`# syntax=`, `# escape=`) in the leading
  region.
- YAML version pins on `uses:` lines (`uses: owner/action@<sha> # v1.2.3`) —
  machine-meaningful pin metadata required by house convention, not prose.

Banned: everything else — `//`, non-doc `/* ... */`, `#` in any in-scope
language. Rationale moves to commit messages, `GLOSSARY.md`, and
`docs/adr/`.

**Scope.** In scope: `js` (js/mjs/cjs/jsx/ts/mts/cts/tsx), `sh`, `py`, `awk`,
`yaml`, `Dockerfile*`, including `*.tpl` templates (rendered output inherits
the policy). Out of scope (single-owner list in `comment-gate/src/nocomments.mjs`):
`.md`, `.json`, `.golden`, `test/golden/`, `test/fixtures/`, dotignore files,
`.env*`, `*.toml`, lockfiles, coverage, logs, and binaries. Extensionless
files (e.g. `.githooks/pre-commit` itself) are out of scope by the same
extension rule — gate scripts must explain their own fail-closed behavior to
humans, and the hook cannot gate its own host.

**Scoping by added lines.** The gate judges only the lines a commit ADDS
(staged diff for the hook; `merge-base` diff for CI). The ~10k existing
comment lines are legacy: they fade as files are touched, and re-adding a
moved comment line IS flagged (it is a new line). Whole-file modes exist for
audits (`check [--all | files]`, `fix --dry-run`), not for the gate.

**The tool.** `comment-gate/src/nocomments.mjs` — node stdlib only, offline, no
tokens. Per-language lexers, each rule pinned by differential fixtures
against the real interpreter (bash `-n` verdicts, awk syntax errors, node
`--check`, python3 `tokenize`/`ast`) in `comment-gate/test/nocomments.test.mjs`:

- sh/awk: `#` starts a comment only at word start (after whitespace or a
  shell metachar) and outside quotes/heredocs — `foo=bar#baz`, `$#`,
  `${v#p}`, `${v/#p/r}`, `$((16#ff))` are literal (all verified against the
  real interpreters; awk `print 1#2` is a syntax error, exactly like bash).
  Command-substitution frames pop on their closing paren (quote state
  survives `x="$(f "$n")"` end to end) and `<<<` here-strings never arm a
  heredoc — both pinned differentially after the phase-2 pre-strip
  differential caught the old scanner over- and under-reporting around them
  (26 false-positive spans, 1,091 missed comments across 23 files).
- js/ts: strings, template literals (with `${}` recursion), and regex
  literals tracked; `/**` kept, other `/*` banned.
- py: python3's own `tokenize` emits COMMENT tokens; docstrings are strings
  and never touched.
- yaml: `#` after whitespace outside quotes; block scalars (`|`, `>`) are
  data — their contents are never findings.
- Dockerfile: line-initial `#` only (trailing `#` is instruction text).

**The allowlist.** The phase-2 strip (#278) restores a small, pilot-verified
set of load-bearing comments — usage headers consumed via `awk` `$0`, the
herdr repo-owned-fork contract header, the e2e smoke header, and single
markers pinned by tests or render-parity. Those lines would otherwise be
permanent gate findings, so the module owns an `ALLOWLIST` applied in every
check mode (`--staged`, `--base`, `--all`, file checks) inside
`collectFindings` and in fix's span selection — allowlisted spans are never
removed, so the stripped tree is final with no restore pass — one owner, no
hook/CI-side copies (#152). Two rule
kinds, both content-pinned: `leading-header` tolerates a file's leading
comment block only while its sha256 matches the recorded pin (shebang
included) — any edit,
growth included, re-flags the lines and forces a conscious re-pin — and
`text` carries one full normalized comment span; a finding matches only
when its normalized length equals the rule's (the 80-char finding clip is
deterministically reconstructable), so no prefix family can grow under a
long rule. The list is data
derived from the pilot's verified arm (intersection of the fixed scanner's
findings on main with the pruned arm's surviving comments), never hand-
waved: a rule that stops matching the tree is a test failure
(`comment-gate/test/nocomments.test.mjs` pins both the data and the filter's exactness,
and pins that fix's dry-run removal target is exactly the non-allowlisted
span set).
It is an analogue of the gitleaks `[[allowlists]]` doctrine: a scoped,
documented exception — never a bypass.

**The gate.** `.githooks/pre-commit` runs `check --staged` for agentic
commits (behind the same `PI_CODING_AGENT` marker early-exit as the
gitleaks gate; manual terminal commits are exempt by the same doctrine;
`pre-merge-commit` exec's pre-commit so merges inherit it), inserted BEFORE
the gitleaks `exec` line (which replaces the process). Fail-closed: a
missing node or script blocks the commit. CI backstop:
`.github/workflows/comment-gate.yml` runs `check --base` on every PR and
push, and `npm run verify -- --only comments` runs the same command locally —
CI backstops where a hosted run is available, and the local floor is the
`--strict` comment step in `.githooks/pre-push`
([ADR-0033](0033-local-ci-mirror-is-the-floor.md)).

**The fix mode.** `fix [--dry-run]` strips banned comments in place, but it
is a reviewed convenience, never the enforcement: every rewritten file must
re-scan clean AND pass the strongest available parser check — python: the
`ast.dump` of original and stripped must be identical; sh: `bash -n`; js:
`node --check`; ts: esbuild transformSync when the devDependency imports
(skipped with a note otherwise). Any failure restores the original bytes.
Two refusals carry the #275 lessons: stripping is refused for `// @ts-*`
directives (silently re-enabling a suppressed diagnostic is a semantic
change parser checks cannot catch) and full-line removal removes exactly the
comment lines, newline included — no phantom blanks, no trailing-space
residue; string/template contents are structurally unreachable.

## Considered options

- **Strip on commit automatically** — rejected: the gate must never rewrite
  files it gates; a `--fix` the human runs and reviews keeps the failure
  modes visible (#275's defects were all fix-mode defects).
- **Ban whole files at once** (fail on any legacy comment) — rejected: it
  would freeze ~10k lines of work behind a big-bang migration for zero
  policy value; added-lines scoping fades the legacy naturally.
- **Lint the working tree instead of the index** — rejected: partial staging
  (`git add -p`) would report lines the commit does not contain; the gate
  reads the index (fallback to worktree only for intent-to-add entries).
- **A grep-based checker** — rejected: every rule that matters (`#` in
  arithmetic, hash-in-strings, heredoc bodies, regex literals, block
  scalars) is context-sensitive; the differential-fixture lexer is the
  smallest honest implementation. Its known conservative misses (shell
  heredocs inside `$()` are handled, but `${x:-"}"}`-style quoting inside
  parameter expansion, YAML flow collections spanning lines around quotes,
  and JS regex-literal corner cases like regex-after-`}` read as division)
  all fail toward NOT reporting.
- **Exempt `.tpl` templates** — rejected: rendered output is shipped code;
  comments there would violate the policy in every provisioned repo.

## Consequences

- New agentic commits cannot add banned comments; the commit either drops
  them into the commit message / GLOSSARY.md / docs/adr/ or the human lands
  them manually (exempt flow, CI still catches).
- Existing comments (~10k lines) remain until each file is touched; the
  audit surface is `check --all` / `fix --dry-run --all`.
- `@ts-` directives cannot be auto-stripped; the rare file that has one needs
  a human decision. The coherent path: TS honors directives in JSDoc form
  (`/** @ts-expect-error */`), which is a kept form — a file reaching for the
  banned `// @ts-ignore` should convert to the JSDoc form or restructure.
  `check` flags the `//` form (commit blocked); `fix` refuses the rewrite.
- The gate's exclusion list and language map live in exactly one place
  (`comment-gate/src/nocomments.mjs`); the hook and workflow call the tool and never
  re-derive them (#152).
- The complexity baseline (`graphscan.py`, `*.sh` universe) is unaffected;
  the new module carries its own owner test via the coverage map.
- Renderer templates keep the policy at render time: templates are in
  scope, so generated repos inherit comment-free shipped code.
- Phase 2 executed the full strip (2026-11-01, #278): 12,249 lines
  removed across 157 files — 146 source files stripped of their comment
  lines (~10.7k), plus the 11 re-bless artifacts (9 template goldens,
  the pimirror pin file, the complexity baseline) contributing the
  balance. The strip commit message's "11,448 comment lines across 156
  tracked source files" is the historical undercount; these derived
  numbers supersede it. The strip carries a content-pinned restore
  allowlist living inside the gate module itself — sha256-pinned
  leading headers and exact-span text rules derived from the pilot's
  pruned arm. Restoring a comment means adding an allowlist rule, never
  editing files past the gate. The strip and its re-bless landed as one
  commit so the tree is never red for bisect.
- Rollback semantics: a pure strip-revert re-adds ~10.9k comment lines
  across 147 files and is refused by `check --staged` locally (10,855
  findings; command and output recorded on #278). CI's `check --base`
  judges added lines since merge-base, so a revert commit on top of main
  is flagged — both behaviors pinned by a fixture in the gate's suite.
  Pushing an ancestor SHA as a branch tip passes CI degenerately
  (merge-base = the tip, empty diff) and cannot reach main as a normal
  push (non-fast-forward is refused); with force it is blocked only by
  branch protection, which could not be confirmed from this session's
  token — verify in repo settings before trusting the floor for
  force-push cases. Merging an ancestor into a descendant is a no-op,
  not a flagged event. The coherent rollback reverts strip and policy
  together in one push, or a human terminal commit accepts one red CI
  run with an immediate forward fix.
- `.sandcastle/main.mts` is a regeneration-parity artifact (#270): the
  stock-init pipeline still emits comments, so during the phase-2 strip
  (#278) the file was excluded from gate scope and its pre-strip bytes
  restored. Closed by #279: `phase_afk_slice` now runs the gate's own
  `fix` as a post-pass of the wiring program, so the emitted artifact is
  born comment-free (rationale stays in the generator's print
  statements; the strip is parser-verified with refuse-on-doubt
  semantics), the exclusion is dropped, the tracked bytes are the
  comment-free regeneration output (parity guard #270 pins them), and
  main.mts is back in gate scope — a differential test asserts that.
  The fixture repos in the phase's suites git-init because the real
  path requires one (init-repo.sh refuses a non-git directory) and the
  post-pass rides `repoRoot()`.
- Two-week evaluation (2026-11-01 → 2026-11-15, #278): friction signals
  are wrong-mechanism substitutions, failed rationale hunts, gate noise,
  and restore-set misses; record on #280 (the close-out review). #278
  was closed-on-merge by the straggler rule via 4498c86's `#278:`
  subject — that closure means the implementation landed, not that the
  evaluation is over; closed issues stay commentable, but the durable
  friction sink is #280.
- #355 (2026-11-05) exercised the restore-set rule: the `.sandcastle/.gitignore`
  entries for the doctor's machine-local state (pin file, cache line)
  carry explaining comments — gitignore is config, not one of the gate's
  in-scope languages (js/ts/sh/py/awk/yaml/Dockerfile), so the gate never
  judged them and nothing needed an allowlist entry. The doctor's own
  shell stays comment-free per the policy.
