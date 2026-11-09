# AGENTS.md

## Handing steps to a human

When work requires steps only the human can run, hand over a **runbook** — and treat every handoff as the only one the human will read:

- **Self-contained every time.** Re-derive the full step list from the current repo and host state at handoff time, even when the steps repeat an earlier handoff verbatim. The human follows the latest message alone — never point back at a previous set ("as before", "same as last time").
- Each step: the exact command in one copy-pasteable block, one line on what it does, and the expected output or visible success signal.
- State preconditions up front (directory to run from, tools/credentials needed), and what to paste back (output, errors) so the agent can take over again.
- **Budget the round trips, not the minutes.** Each handoff costs one round trip; the binding cost is how many, not how long one takes. Given a choice between one ~5-minute handoff carrying everything needed and four crisp 1-minute ones, take the long one — the drip is how #366 spent eight waves on 18 failures.
- **A paste-back carries the complete evidence for the question it answers.** The command in the step must be the command that produces that evidence: write the run to a file (`tee`) and read the file, each failure in full including its title. A `tail` of a test run drops the failing test's name and costs a whole extra round trip to recover it. Each step names its success signal, never a bare exit code.
- **The first handoff of a host session fingerprints the machine** — `uname -m`, `bash --version`, `node -v`, `command -v node`. Five of #366's failures shared one environment root that only a fingerprint exposed.
- **Budget every handoff: ≤4 steps, ~3 minutes of human time.** Longer procedures split into sequential handoffs (the next lands when the results come back) or become a `wizard` script. One step may chain several commands in one block; expected output is one line. Completed steps are recorded on the ticket, never re-listed; the paste-back list is ≤6 items.
- Multi-stage manual procedures (provisioning, credentials, third-party dashboards, migrations) → generate a fresh `wizard` script instead of prose.

## An interactive session ends at merge

**End an interactive session at its first landed merge.** The merge is the deliverable; host validation — full-suite runs, CI watch, fix waves on the host — is new work and opens a new session. AFK runs are exempt: their own prompt already bounds each one-ticket session.

- **The brief is a handoff, not a farewell.** Produced with the `handoff` skill and posted as a ticket comment — durable, it survives this session — it carries what landed (shas), what to run, and what "green" means, so the next session starts from evidence instead of this transcript.
- **The next task belongs to the next session**, however small it looks from inside the context that merged. One session ran exploration, a relocation, its PR, its merge, then eight host-validation waves over 18 reds — five compactions in one transcript.

## The advisor trigger counts failure density

**Consult the advisor when one evidence bundle shows more than one distinct root cause** — a human paste-back, a CI run the agent reads in full, a test log under analysis. The narrow clause stands unchanged: two consecutive materially equivalent failed attempts, or a fix that recreates an earlier failure, still triggers the consultation.

- **Equivalence is not the count.** Failures tracing to two distinct roots trip the trigger even when no two of them are equivalent. One wave's failures were distinct symptoms of a single root, no two equivalent — the literal rule never fired, and the advisor was consulted 3 of 8 times, each on the human's nudge.

## HITL decision prompts

When a decision goes to the user, lead with a **plain-language framing** before any options: name the situation in domain terms, show the collision concretely (a concrete example from this run), state what the decision changes — then present the options, each worded as the change the user will observe. An option label naming an exception class, a config key, or an internal phase name needs either the framing in front of it or a rewrite as the observable change. The framing earns its length when the decision depends on run context the user doesn't have; otherwise one sentence is enough. Compose the framing before the options, never as a recovery after the user replies. Round format: the `grilling` skill.

## Agent commit gate

Commits made from any Pi session in this repo must pass a gitleaks scan of the staged content first. Layers, in enforcement order: `.pi/extensions/gitleaks-gate.ts` blocks commit tool calls and common bypasses (`--no-verify`/-n, `core.hooksPath` overrides, `env -i`/`--ignore-environment`, `env -u NAME` incl. attached `-uNAME`, `env --unset[=]NAME`, `unset PI_CODING_AGENT`); `.githooks/pre-commit` + `pre-merge-commit` (activated per clone with `git config core.hooksPath .githooks`) gate the actual commit; the `secret-scan` workflow definition backstops it in CI, and `npm run verify -- --only secrets` scans a range locally (the mirror of that workflow's command). The `PI_CODING_AGENT` marker is a discrimination convenience, not an enforcement floor — when a hosted run is unavailable, the floor is the local push gate: `.githooks/pre-push` runs the comment gate, this scan and the complexity baseline with `--strict` over the range being pushed, and refuses the push if any of them cannot run ([ADR-0033](docs/adr/0033-local-ci-mirror-is-the-floor.md)). A landing states which `npm run verify` steps ran and which skipped. Manual terminal commits are exempt **by design** (the human's flow is intentionally ungated); this is not an oversight. If gitleaks is missing, the hook blocks with the checksum-verified install command in its output. Do not bypass the gate: benign findings get a scoped `[[allowlists]]` entry in `.gitleaks.toml` instead. Accepted residuals (documented, not fixed): `git hash-object`/`commit-tree` plumbing skips hooks entirely; content staged by a script the agent executes (e.g. `bash script.sh` that itself commits) is invisible to the extension and reaches an exempt-free hook if the script strips the marker; a literal `-n` inside a quoted commit message triggers a false-positive bypass block (harmless — reword and retry); quoted prose after `git` that contains a revision verb (`commit`, `merge`, `rebase`) across newlines with no `|`, `;` or `&` in between — e.g. a heredoc issue body saying "git … then commit" — matches the revision-creating-command regex and blocks a non-revision call (harmless — reword and retry, or pass the body as a file); all are the same documented class: the matcher scans the whole command string by design, because quote-stripping or segment scoping could mask a real revision-creating command (#123).

## Local CI mirror

`npm run verify` runs, on this machine, the checks the `.github/workflows/` definitions carry: the comment gate over the branch's added lines, a gitleaks scan of its commits, actionlint, the repowise health ratchet, `npm run complexity`, and the suite through `suite-log-verdict.sh` (so a skip still refuses). The suite step is **change-scoped** (#523): it runs the domains the branch touches plus the always-run cross-domain contract group, names every domain it did not run, and fails closed on a path no domain owns — the map is `domains.json`, its prose home is `docs/architecture/gates.md` (`## Change-scoped selection`), and `--all` runs the whole tree. It exits 0 only when every step that ran passed; a missing tool skips loudly with its install line rather than passing silently, unless `--strict` is asked for — then it FAILS the step, which is what `.githooks/pre-push` uses, because with no hosted run available the mirror is the floor ([ADR-0033](docs/adr/0033-local-ci-mirror-is-the-floor.md)) and a landing states which steps ran and which skipped. **A landing runs `npm run verify -- --all`** — the scoped form is for working edits, and ADR-0033's floor claim for the suite rests on the whole-tree run.

It is **not** independent verification — same commands, same machine, same operator. It exists because Actions can be unavailable (a private repo's monthly minutes, a billing block): every workflow dies at dispatch with zero steps, no check is gating anything, and a landing's floor becomes whatever ran locally. Use it to produce that evidence, and say in the PR body which steps ran and which skipped. The macOS job's purpose — GNU-vs-BSD divergence — is still only served by a Mac.

## Code comments

Do not create code comments. Rationale lives in commit messages, `GLOSSARY.md`, and `docs/adr/` — not next to the code, where it rots and burns read tokens (#273/#275). Policy and rationale: `docs/adr/0016-no-comments-in-code.md`; the deterministic gate is `comment-gate/src/nocomments.mjs` (#422, its own folder with the contract, suites and wiring inventory; offline, stdlib-only).

- **Kept forms**: JSDoc `/** ... */` (including `/** Seam: ... */` test headers), shebangs, Dockerfile `# syntax=`/`# escape=` parser directives, and the `uses: owner/action@<sha> # vX.Y.Z` version pins in workflows. Everything else — `//`, non-doc `/* */`, `#` prose — is banned in js/ts/sh/py/awk/yaml/Dockerfile (and `*.tpl` templates).
- **Enforcement**: the pre-commit hook runs `check --staged` for agentic commits (same `PI_CODING_AGENT` early-exit as the gitleaks gate; manual terminal commits exempt; `comment-gate.yml` carries the same command for CI, and the local floor is the `--strict` comment step in `.githooks/pre-push`, ADR-0033). Only **added/changed lines** are judged — the ~10k legacy comment lines fade as files get touched; re-adding a moved comment line is flagged.
- **Allowlist**: the phase-2 strip's restored load-bearing comments (usage headers, pinned markers — issue #278) are tolerated by a content-pinned allowlist inside the module, applied in every check mode and in fix's span selection; header rules carry a sha256 pin so any drift re-flags the lines. Restoring a comment means adding it there, never bypassing the gate.
- **Cleanup** is `node comment-gate/src/nocomments.mjs fix --dry-run <files>` then `fix` — a reviewed convenience with parser-verified rewrites, never the enforcement. If a file needs `@ts-*` directives kept or a rewrite the verifier refuses, handle it by hand.
- Comments that would explain a decision: put the why in the commit message; put the vocabulary in `GLOSSARY.md`; put the trade-off in an ADR.

## Agent skills

### Issue tracker

GitHub Issues on `MigukNamja/run-pi-in-colima`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), plus supplementary lifecycle labels for states no triage skill produces (owned by the same doc). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Architecture map

- `docs/architecture/domain-map.md` is the architecture's entry point: seven
  services, four code trees, six seams.
- Reading order: domain map → the service's folder `README.md` (its contract,
  including the `## Interface` section) → that service's owning suites →
  source last.
- A service folder's `README.md` is authoritative over the map's summary of it.
- Do not infer a domain's behaviour from `bin/lib/` file names:
  `docs/architecture/host-tree.md` and `docs/architecture/scaffold-payload.md`
  carry the one-line purposes.
- `docs/architecture/gates.md` is the enforcement model: one row per gate —
  what it judges, its executor command, every wiring site, which layer is the
  floor today, its exit codes, and the owning suite (ADR-0034). Read it before
  changing a hook, a workflow, a `verify-local.sh` step, or a gate script.

## Exploratory work lives in `.scratch/`

Probes, recon scripts and throwaway experiments go in `.scratch/` (gitignored) — never a tracked `spike/` folder beside source. Committed exploratory code is judged as production by the shape ratchet (#474's probe: four discovery and tail functions at CCN 15–25 blocked a push), and nothing an experiment leaves behind is unrecoverable — `git show <sha>:<path>` returns it. Whatever the experiment proves is the deliverable: a tracked note beside the service `README.md` (e.g. `vito/orchestrator/474-observation-note.md`) or a ticket comment; the instrument is deleted when its ticket closes.

## Host-tree hygiene

An AFK run may be in flight at any moment — the queue is launched repeatedly — so an interactive session in this repo must **not leave uncommitted tracked edits in the host main tree** when it idles or ends its turn. Either commit the work to a side branch, or `git stash push -m "<session> <what>"` before stepping away. The in-flight (or next) run's end-of-run sync (#188) merges into exactly this tree; git refuses a dirty one, and the run's commits stay stranded on `afk/staging` until a human repairs it — the #187 incident's exact shape.

- **Self-check before stepping away**: `git status --porcelain --untracked-files=no` — empty output means launch-safe. (Untracked/ignored scratch — `.scratch/`, `docs/research/`, `tmp/` — is exempt: the preflight and git's merge refusal trigger on **tracked** files only.)
- **"Inert for the in-flight run" is an invalid judgment.** No session can know which files a future sync will need to rewrite; a tracked edit that looks unrelated today is tomorrow's merge refusal.
- If the preflight refuses, follow its named repair on stderr (same vocabulary as `bash bin/lib/afksync.sh --preflight`): commit, stash, or discard the named files — never mid-merge, never force.


## Session logs

Pi session transcripts (JSONL, one per run) land in `.sandcastle/pi-sessions/` — machine-local (gitignored), never committed. Read them for retrospectives or to reconstruct what a past session did; quote findings into ticket comments rather than referencing the files.
