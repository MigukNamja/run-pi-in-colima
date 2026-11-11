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

## Gates and comments — the pointers

The enforcement inventory lives in [`docs/architecture/gates.md`](docs/architecture/gates.md) (the layer table, the gate rows, the floor column); `.githooks/` is what actually runs; [`.github/workflows/README.md`](.github/workflows/README.md) carries the per-workflow definitions; [`comment-gate/README.md`](comment-gate/README.md) holds the comment policy and its allowlist; ADR-0016 + ADR-0033 in `docs/adr/` are the rulings. `npm run gate` runs the push layer's exact command by hand.

- Do not bypass the gate: benign findings get a scoped `[[allowlists]]` entry in `.gitleaks.toml`; a restored comment gets an allowlist entry — never a bypass.
- Manual terminal commits are exempt **by design** — not an oversight (ADR-0016).
- A landing runs `npm run verify -- --all`; the scoped form is for working edits, and the landing states which steps ran and which skipped (ADR-0043).
- Never write code comments (ADR-0016): the why goes in the commit message, vocabulary in `GLOSSARY.md`, trade-offs in `docs/adr/`.

## Agent skills

### Issue tracker

GitHub Issues on `MigukNamja/run-pi-in-colima`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), plus supplementary lifecycle labels for states no triage skill produces (owned by the same doc). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Prompt prefix cost

What one session's prompt prefix costs, how to measure it, and what each lever would save: `docs/agents/prefill.md` (composition table, measurement command, recorded baseline, lever table).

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
