# AGENTS.md

## Handing steps to a human

When work requires steps only the human can run, hand over a **script**:

- Before blocking on the human, **consult the advisor**; if there is another way, take it rather than waiting.
- State preconditions up front (directory, tools, credentials)
- **Prove the step is theirs, then fingerprint both machines** — the workspace is the host tree mounted rw (one git dir), so a step "on their Mac" is often already done here: `git log -1` first, then `uname -m`, `bash --version`, `node -v`, `command -v node`.
- Create a bash script in .scratch/ to hand over
- Its output goes to a logfile in tmp/ the agent reads back
- **Budget every handoff: ≤2 steps, ~1 minute of human time.** Longer procedures split into sequential handoffs (the next lands when the results come back) or become a `wizard` script. Completed steps are recorded on the ticket, never re-listed; the paste-back list is ≤6 items.

## An interactive session ends at merge

**End an interactive session at its first landed merge.** The merge is the deliverable; host validation — full-suite runs, CI watch, fix waves — is new work and opens a new session. AFK runs are exempt: their own prompt already bounds each one-ticket session.

- **The brief is a handoff, not a farewell.** Produced with the `handoff` skill and posted as a ticket comment (durable, it survives this session) — it carries what landed (shas), what to run, and what "green" means, so the next session starts from evidence instead of this transcript.
- **The next task belongs to the next session**, however small it looks from inside the context that merged.
- **A verified branch is merged, not offered** — asking the human to approve the merge turns a finished ticket into a waiting room. Merge, then close the ticket (`#<n>:` subjects; `627:` never matches) and label its follow-ups.

## The advisor trigger counts failure density

**Consult the advisor when one evidence bundle shows more than one distinct root cause** — a human paste-back, a CI run the agent reads in full, a test log under analysis. Two consecutive materially equivalent failed attempts, or a fix that recreates an earlier failure, still trigger it.

- **Equivalence is not the count.** Failures tracing to two distinct roots trip the trigger even when no two of them are equivalent — a wave of failures that are distinct symptoms of a single root never fires it.

## HITL decision prompts

When a decision goes to the user, lead with a **plain-language framing** before any options: name the situation in domain terms, show the collision concretely, state what the decision changes — then present the options, each worded as the change the user will observe. An option label naming an exception class, a config key, or an internal phase name needs either the framing in front of it or a rewrite as the observable change. The framing earns its length when the decision depends on run context the user doesn't have; otherwise one sentence is enough. Compose it before the options, never as a recovery after the user replies. Round format: the `grilling` skill.

## Gates and comments — the pointers

The enforcement inventory lives in [`docs/architecture/gates.md`](docs/architecture/gates.md) (the layer table and the floor column); `.githooks/` is what actually runs; [`.github/workflows/README.md`](.github/workflows/README.md) carries the per-workflow definitions; [`comment-gate/README.md`](comment-gate/README.md) holds the comment policy and its allowlist; ADR-0016 + ADR-0033 in `docs/adr/` are the rulings. `npm run gate` runs the push layer's exact command by hand.

- Do not bypass the gate: benign findings get a scoped `[[allowlists]]` entry in `.gitleaks.toml`; a restored comment gets an allowlist entry — never a bypass.
- Manual terminal commits are exempt **by design** (ADR-0016).
- A working edit runs `npm run verify` (scoped to touched domains) on the **committed** tree (`git ls-files` pins miss added files); `--all` is the AFK boundary's landing form, never an interactive session's. A landing names the steps it ran and skipped (ADR-0043).
- Never write code comments (ADR-0016): the why goes in the commit message, vocabulary in `GLOSSARY.md`, trade-offs in `docs/adr/`.

## Test conventions

**Fixtures, tests and scripts do not shell out to host-specific binaries** — `test/portability.test.mjs` is the guard over tracked `test/`, `bin/` and `.github/scripts/` (setsid, GNU timeout, `readlink -f`, `stat -c` without its BSD pair, `date -d`, `sed -i` without an attached backup suffix, `grep -P`, `xargs -r`, `mktemp --suffix`, `mapfile`, `ps axo`); a legitimate hit gets a pinned, reasoned allowance entry there or a portable replacement — never a bypass.

## Agent skills

- **Issue tracker** — GitHub Issues on `MigukNamja/run-pi-in-colima`, managed with the `gh` CLI; a ticket's commits carry `#<n>: <what changed>` subjects and the launcher's closure parses them. See `docs/agents/issue-tracker.md`.
- **Triage labels** — the five-role vocabulary plus supplementary lifecycle labels, all owned by the same doc. See `docs/agents/triage-labels.md`.
- **Domain docs** — single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
- **Prompt prefix cost** — what one session's prompt prefix costs, how to measure it, what each lever would save: [`docs/agents/prefill.md`](docs/agents/prefill.md#the-lever-table) (composition, measurement command, baseline card, lever table).
- **Architecture map** — `docs/architecture/domain-map.md` is the entry point: seven services, four code trees, six seams. Reading order: domain map → the service's folder `README.md` (its contract, including `## Interface`) → owning suites → source last. A service folder's `README.md` is authoritative over the map's summary. Do not infer a domain's behaviour from `bin/lib/` file names: `docs/architecture/host-tree.md` and `docs/architecture/scaffold-payload.md` carry the one-line purposes. `docs/architecture/gates.md` is the enforcement model — one row per gate: what it judges, its executor command, every wiring site, the floor layer, its exit codes, its owning suite (ADR-0034); read it before changing a hook, a workflow, a `.github/scripts/verify-local.sh` step, or a gate script.

## Exploratory work lives in `.scratch/`

Probes, recon scripts and throwaway experiments go in `.scratch/` (gitignored) — never a tracked `spike/` folder beside source. Committed exploratory code is judged as production by the shape ratchet, and nothing an experiment leaves behind is unrecoverable — `git show <sha>:<path>` returns it. Whatever the experiment proves is the deliverable: a tracked note beside the service `README.md` (e.g. `vito/orchestrator/474-observation-note.md`) or a ticket comment; the instrument is deleted when its ticket closes.

## Host-tree hygiene

An AFK run may be in flight at any moment, so an interactive session must **not leave uncommitted tracked edits in the host main tree** when it idles or ends its turn: commit the work to a side branch, or `git stash push -m "<session> <what>"` before stepping away. The end-of-run sync (#188) merges into exactly this tree; git refuses a dirty one, and the run's commits stay stranded on `afk/staging` until a human repairs it.

- **Self-check before stepping away**: `git status --porcelain --untracked-files=no` — empty output means launch-safe. (Untracked/ignored scratch — `.scratch/`, `docs/research/`, `tmp/` — is exempt: the preflight and git's refusal trigger on **tracked** files only.)
- **"Inert for the in-flight run" is an invalid judgment.** No session can know which files a future sync will need to rewrite; a tracked edit that looks unrelated today is tomorrow's merge refusal.
- If the preflight refuses, follow its named repair on stderr (same vocabulary as `bash bin/lib/afksync.sh --preflight`): commit, stash, or discard the named files — never mid-merge, never force.

## Session logs

Pi session transcripts (JSONL, one per run) land in `.sandcastle/pi-sessions/` — machine-local (gitignored), never committed. Read them to reconstruct a past session; quote findings into ticket comments rather than the files.
