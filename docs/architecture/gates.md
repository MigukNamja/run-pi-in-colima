# The gates — one row per enforcement surface

This page answers the question the architecture map does not: **what refuses what, in which layer, and with which exit code** — for the checks this repo runs on its own changes. It is to enforcement what [`host-tree.md`](host-tree.md) is to modules: one inventory, one row per surface, pinned to the live wiring in both directions.

Three things stay where they are, and this page defers to them rather than copying:

- the **commands themselves** — `.githooks/pre-commit`, `.githooks/pre-merge-commit`, `.githooks/pre-push`, `.github/scripts/verify-local.sh`, and the `.github/workflows/*.yml` definitions;
- the **rulings** — ADR-0016 (no comments in code), ADR-0032 (the repowise health ratchet), ADR-0033 (the local mirror is the floor), ADR-0034 (this inventory exists, and the `gates/` tree is deferred), ADR-0041 (a floor cell is a falsifiable claim about this machine), and ADR-0044 (the launcher is a fifth floor token — the landing path is a fourth enforcement layer);
- the **per-workflow definitions** — [`.github/workflows/README.md`](../../.github/workflows/README.md), which says what each workflow file checks and why the files are a definition rather than an executor.

## The vocabulary, once

- A **gate** is a check that can *refuse an act* — commit, push, merge, land, close. Its exit code is a decision, not a report.
- An **eval** is a check that produces evidence and refuses nothing: the live docker smoke, the image smoke battery at build. It is listed here because "which checks exist" is one question, but its failures are read by a human, not propagated by a hook.
- The **wiring** is the file that makes a gate run. Every gate here is wiring plus, at most, one implementation.
- The **floor** is the layer that is authoritative *today*, on *this* machine. ADR-0033 moved the floor from hosted Actions to the local push gate; the workflows remain the definition and come back into force with no rewrite if a hosted run is ever restored.
- The **floor vocabulary** is the small set a floor cell speaks, because a floor cell is a falsifiable claim about *this* machine (ADR-0041), pinned against the wiring: **hook** — a `.githooks/` script runs the check and refuses the act; **human act** — `npm run verify`, opt-in, no hook carries it; **workflow only** — the only definition is a workflow that cannot dispatch today (ADR-0033); **launcher** — the AFK launcher runs the check and refuses the landing: a human's own merge or push never meets it, and no hook and no workflow carries it (ADR-0044); **none** — nothing runs it. A cell may carry a pair joined by `+` when the floor differs by machine state; `health` is that case: **hook + none**.
- An **exemption** is which actor a layer gates. This is the single most misread property of this repo's model: the commit-time layers key on the `PI_CODING_AGENT` marker (agents gated, manual terminal commits exempt **by design**), while the push-time layer gates **every committer**.

## The layers, in the order a change meets them

| # | Layer | Trigger | Who it gates | Can it refuse? |
|---|-------|---------|--------------|----------------|
| 1 | `.pi/extensions/gitleaks-gate.ts` | a tool call that would create a commit | agent sessions only | yes — the tool call never runs |
| 2 | `.githooks/pre-commit` | `git commit` (and `.githooks/pre-merge-commit` execs it, so merges inherit it) | agent sessions only, by the marker | yes — fail-closed, a missing tool blocks |
| 3 | the AFK boundary's landing gates — `afk-run/src/afksync.mjs` (`LANDING_GATES`) | the launcher's end-of-run sync, after each AFK session (`bin/afk.sh`) | an AFK run's `afk/staging` commits only — a human's own merge or push never meets it | yes — the landing is refused, the commits stay stranded (ADR-0044) |
| 4 | `.githooks/pre-push` | `git push` of a ref that is `HEAD` | **every committer** | yes — the floor |
| 5 | `.github/workflows/*` | a hosted run, when one dispatches | every push and PR | only if it dispatches — hosted Actions is usage-blocked here (ADR-0033) |
| 6 | `macos.yml` | a hosted macOS run | every push to `main` | only if it dispatches; **no Linux local equivalent exists** |

Layer 1 is feedback, not enforcement: it scans the index at tool-call time, so a command that stages its own content (`git commit -am`, `git add -A && git commit`) is caught by layer 2 instead. Layers 1 and 2 are the two an agent experiences; layer 3 is the one an unattended run's work must clear to reach the host branch at all (ADR-0044); layer 4 is the one that is load-bearing.

`npm run gate` runs layer 4's exact command by hand. `npm run verify` runs the whole mirror — all six steps, no `--strict` — and is a deliberate human act for the multi-minute suite, not a hook (ADR-0033).

## The gates

| Gate | Judges | Executor | Wiring | Floor today | Refusal / exit codes | Owning suite |
|------|--------|----------|--------|-------------|----------------------|--------------|
| `comments` | banned comment syntax on **added lines only** — the staged index, or `merge-base(BASE,HEAD)..HEAD` | `node comment-gate/src/nocomments.mjs check --staged` / `check --base REF` | `.githooks/pre-commit`, `.githooks/pre-push` → `verify-local.sh --only comments`, `.github/workflows/comment-gate.yml`, `bin/lib/afkslice.sh` (the `fix` post-pass over generated code) | **hook** — local pre-push, every committer, over the pushed range | `0` clean, `1` findings or failure, `2` usage or internal error. The gate's own modes (`check`, `fix`, `scope`) are documented in its usage text and its folder contract, [`comment-gate/README.md`](../../comment-gate/README.md) | [`comment-gate/test/nocomments.test.mjs`](../../comment-gate/test/nocomments.test.mjs), [`comment-gate/test/commitgate.test.mjs`](../../comment-gate/test/commitgate.test.mjs), [`comment-gate/test/qualitygate.test.mjs`](../../comment-gate/test/qualitygate.test.mjs) |
| `secrets` | staged content (layer 2), the pushed range (layer 3), full history (CI) | `gitleaks git --redact --staged` (layer 2) and `gitleaks git --redact --log-opts BASE..HEAD .` (layer 3) | `.githooks/pre-commit` (exec replaces the hook process), `.githooks/pre-push` → `.github/scripts/verify-local.sh --only secrets`, `.github/workflows/secret-scan.yml`, config `.gitleaks.toml`, pin `.github/actions/install-gitleaks/action.yml` | **hook** — local pre-push, every committer, over the pushed range | gitleaks' own non-zero means blocked; verify-local's `3` (tool missing) becomes **FAIL** under `--strict`. A benign finding gets a scoped `[[allowlists]]` entry in `.gitleaks.toml`, never a bypass | [`comment-gate/test/commitgate.test.mjs`](../../comment-gate/test/commitgate.test.mjs), [`test/citestjob.test.mjs`](../../test/citestjob.test.mjs) |
| `complexity` | the module graph against the committed baseline — cycles at zero, fan-out / depth / edge budgets (rules A1–A4) | `python3 bin/lib/graphscan.py`, executed through `npm run complexity` | `.githooks/pre-push` → `.github/scripts/verify-local.sh --only complexity`, `.github/workflows/test.yml`, `package.json` (`complexity`, `complexity:rebaseline`) | **hook** — local pre-push, every committer, over the pushed range | `0` within baseline, non-zero on a finding. A rebaseline is deliberate (`npm run complexity:rebaseline`) and a change may never invoke it on itself | [`test/complexity.test.mjs`](../../test/complexity.test.mjs) |
| `workflows` | every `.github/workflows/*.yml`, by actionlint | `"$ACTIONLINT_BIN"` with **no path arguments** (discovery is the property under test) | `.github/workflows/test.yml`, `.github/workflows/workflow-lint.yml`, `.github/scripts/verify-local.sh --only workflows`, pin `.github/actions/install-actionlint/action.yml` | **human act** — `npm run verify`; no hook layer, so a YAML typo is caught only when a human runs the mirror | actionlint's own non-zero; verify-local `3` when the tool is absent | [`test/workflowlint.test.mjs`](../../test/workflowlint.test.mjs) |
| `health` | changed files against the base for **code-shape findings at high or above**, ratcheted from `origin/main...HEAD` | `repowise health check REF...HEAD --fail-on worsened --fail-at high` | `.github/workflows/quality-gate.yml`, `.githooks/pre-push` (the ratchet runs directly there, after the strict three — advisory when repowise is absent), `package.json` (`quality` → `npm run quality`), `.github/scripts/verify-local.sh --only health` | **hook + none** — with repowise installed, the pre-push ratchet runs after the strict three and a worsened high finding blocks; with repowise absent nothing runs the check — the hook prints the install line and exits 0, and `npm run verify` skips the step. The advisory-when-missing state is the **none** half; the three blocking gates have already run at that point | a worsened finding at high or above blocks; no tool installed prints the pinned install line and exits `0` (shape debt is recoverable by the next commit) | no in-repo suite — the tool is external and pinned by `.github/workflows/quality-gate.yml` and ADR-0032 |
| `suite` | the domains the diff touches, plus the always-run cross-domain contract group — every `*.test.mjs` glob those domains own | `node .github/scripts/domains.mjs run --base REF` (one domain's suite at a time, TAP — for every `tap: true` entry the runner strips any `--test-reporter`/`--test-reporter-destination` a host's `NODE_OPTIONS` carries and pins `--test-reporter=tap` itself, so TAP is the runner's guarantee, not a property each manifest command remembers; each log judged by `.github/scripts/suite-log-verdict.sh`); `--all` runs every domain | `.github/workflows/test.yml`, `.github/workflows/macos.yml` (both still run `npm test`, the whole tree), `.github/scripts/verify-local.sh --only suite` | **human act** — `npm run verify`, opt-in; no hook runs the suite (ADR-0041 declines it for the push gate), and the macOS half needs a Mac | nothing runs the suite before a push — a failed domain refuses `npm run verify`, and refuses `test.yml` / `macos.yml` only when one dispatches; a **skip is not a pass** — the verdict script refuses a skipped bite test, and a domain that cannot run says so by name | [`test/citestjob.test.mjs`](../../test/citestjob.test.mjs), [`test/domainmap.test.mjs`](../../test/domainmap.test.mjs), [`test/verifylocal.test.mjs`](../../test/verifylocal.test.mjs) |
| `closure` | landed-but-open issues — close-implies-merged (#260) | `bash .github/scripts/straggler-close.sh BEFORE SHA` | `.github/workflows/straggler-close.yml` (push to `main`) | **workflow only** — `.github/workflows/straggler-close.yml`, which cannot dispatch today; there is no local equivalent, and the failure is fail-soft | `continue-on-error: true` — a tracker failure leaves the issue open for the next push, never fails the landing | [`test/straggler.test.mjs`](../../test/straggler.test.mjs) |
| `main-red` | whether `main`'s suite is red — opens, updates and closes the tracker issue | `bash .github/scripts/main-red-tripwire.sh trip` / `recover` | `.github/workflows/test.yml` (on `main`) | **workflow only** — `.github/workflows/test.yml` on `main`, which cannot dispatch today | never refuses a change; the tripwire's own exit code is the signal | [`test/citripwire.test.mjs`](../../test/citripwire.test.mjs) |
| `shape` | the AFK branch's own diff — `merge-base(host branch, afk/staging)...afk/staging` — against the repowise health ratchet: code-shape findings at high or above, worsened rather than absolute (the `health` row's judge, over the branch's own range — ADR-0042) | `bash .github/scripts/verify-local.sh --only health` with `VERIFY_BASE=<merge-base> VERIFY_HEAD=afk/staging` pinned — the mirror's health step is the executor, so the ratchet's threshold lives in exactly one place | `bin/afk.sh`'s end-of-run path → `afk-run/src/afkqueue.mjs` (one sync per session, plus startup and cleanup) → `afk-run/src/afksync.mjs` (`LANDING_GATES`, the registry `endOfRunSync` dispatches) | **launcher** — the boundary runs it and refuses the landing; a human's own merge or push never meets it; no hook and no workflow carries it (ADR-0044) | `0` clean — a `SKIP health` line (repowise absent) relays loudly on a console-visible line and the landing proceeds, the mirror's own skip-when-missing semantics (ADR-0032); any other non-zero refuses as refusal kind `shape` → `ready-for-agent` merge-blocked bug — a red verdict, a wedged run killed at the hard 120s bound, a misconfigured gate; a timeout is a refusal, never a skip | [`afk-run/test/afksyncrunner.test.mjs`](../../afk-run/test/afksyncrunner.test.mjs) |
| `suite` | the merged tree — the staging branch merged into the host branch, materialized as a throwaway probe commit (`git commit-tree`, no ref) and checked out into a temp worktree under `tmp/` — against the full test suite; runs only on the gated non-ff reconcile path, where a fast-forward is impossible (ADR-0014's gate ③) | `npm ci --no-audit --no-fund --loglevel=error`, then `npm test`, cwd = the throwaway worktree, under the hard `AFK_TEST_TIMEOUT_SECS` bound (default 600s) | `bin/afk.sh`'s end-of-run path → `afk-run/src/afkqueue.mjs` → `afk-run/src/afksync.mjs` (`LANDING_GATES`, dispatched over the materialized merged tree) | **launcher** — the boundary runs it and refuses the landing; a human's own merge or push never meets it; no hook and no workflow carries it (ADR-0044) | `0` lands; any other non-zero refuses as refusal kind `suite` → `ready-for-agent` merge-blocked bug — a red suite, a failed dependency install, a wedged run killed at the bound, a misconfigured gate; the gate's own scaffolding failing (git too old, probe commit, worktree) refuses as `capability`/`plumbing` → `ready-for-human`; a timeout is a refusal, never a skip | [`afk-run/test/afksyncrunner.test.mjs`](../../afk-run/test/afksyncrunner.test.mjs) |

Three properties of that table are worth stating outright, because each is read wrong:

- **The floor column speaks the five-token vocabulary, and the pin holds it to the wiring.** `comments`, `secrets` and `complexity` claim **hook**; `suite` and `workflows` claim **human act**; `closure` and `main-red` claim **workflow only**; `health` claims **hook + none** — enforced by the pre-push ratchet when repowise is installed, refused by nothing when it is absent; `shape` and `suite` claim **launcher** — the landing gates the boundary's own dispatch runs (ADR-0044). The asymmetry is ADR-0033's ruling, not an accident: a leak is unrecoverable and a shape regression is recoverable by the next commit. A floor cell is a falsifiable claim about this machine (ADR-0041, extended to the landing path by ADR-0044): the pin derives the hooks' actual invocations from `.githooks/` and the landing rows from `afk-run/src/afksync.mjs`'s `LANDING_GATES` registry — the same table `endOfRunSync` dispatches from — and fails a row whose claim no file backs.
- **`closure` and `main-red` refuse nothing — and today neither can be triggered.** They are gates on the *tracker*, not on a change; they appear here because "what enforces what" is one question and a reader who finds only the content gates will assume the tracker has none. Both ride workflows that cannot dispatch (ADR-0033), so a red `main` has no local signal; the only local signal is a human running `npm run verify`.
- **The launcher floor covers the landing, not the launch.** The launcher's launch-time checks — `bin/afk.sh`'s docker and credential-store preflight and the image smoke battery — judge the *host*, not a diff, and refuse a *launch*, which the act list above does not carry; their contracts live in `bin/afk.sh` and `bin/lib/imagebuild.sh`, and their absence from this table is the stated scope boundary, not an oversight.

## The evals

| Eval | Produces | Runs | Refuses |
|------|----------|------|---------|
| the live docker smoke — `test/e2e/smoke.sh` | evidence over the real seams: provisioning, both images, the proxy sidecar, a live launch | `RPI_E2E=1 bash test/e2e/smoke.sh` by a human on a docker host, and `.github/workflows/e2e-smoke.yml` (`workflow_dispatch` plus a nightly cron) — the script skips itself cleanly when docker is absent | nothing. Its offline half is pinned by [`test/e2esmoke.test.mjs`](../../test/e2esmoke.test.mjs); the live half is human-read |
| the image smoke battery (`IMAGE_SMOKE`) | stop-path probe, baked-payload sizes, secret sweep at every image build | `bin/lib/imagebuild.sh` / `bin/lib/interactivebuild.sh` during `bin/init-repo.sh` and any launch that rebuilds | the **build**, not a change: a refused battery stops the image from replacing the one in use |
| the `macos.yml` suite | GNU-vs-BSD divergence | a hosted macOS runner | nothing where it cannot run — and that is the point: on Linux there is no local equivalent, so the push gate cannot cover it |

## Change-scoped selection — which domains a diff runs

`suite` used to mean the whole tree, every time: a one-service edit paid for every suite, and a one-line docs fix paid the same. It now selects. The runner resolves the paths a diff touches, maps each to the domain that owns it, and runs only those domains' suites plus an always-run **contract group** of cross-domain pins. The whole tree is still one command — `--all` — and that is the form a landing uses.

The scope ladder behind this selection is [ADR-0043](../../docs/adr/0043-verification-is-a-four-rung-ladder.md): four rungs ordered by the scope one run covers — a **sub-domain** (a path subset under a domain: `bin/`, `.sandcastle/`, `test/` under `host`), a **domain** (paths with exactly one owner — the rows of the table below), the **system** (all domains: `--all`, the landing form) and the **host full system test** (the live docker smoke, [the evals](#the-evals)) — chosen by coverage per unit of run time. The boundary's landing gates are separate rows, not this ladder's: #548 records the ones that already ship, and #541/#542 add theirs in the changes that add their wiring — ADR-0043's ordering constraint, a boundary gate ships before or with the per-ticket change.

The map has one home: [`domains.json`](../../domains.json), read by [`domains.mjs`](../../.github/scripts/domains.mjs). This page states the rule; the JSON is the wire form; the tree, `package.json`, this table and the JSON are pinned to each other in both directions by [`test/domainmap.test.mjs`](../../test/domainmap.test.mjs). Adding a folder means adding a row in both places — the pin refuses one without the other.

What the runner reads, in order:

1. **The touched set** is every path in `base...HEAD`, the index, the worktree, and untracked non-ignored files. A path the diff does not touch cannot select a domain.
2. **A global trigger selects every domain** — `domains.json`, `package.json`, `package-lock.json`, `.gitleaks.toml`, `.complexity-baseline.json`, `.githooks/`, `.github/`. The verification surface itself moved, so a reduction is not safe.
3. **A touched path selects its owning domain.** Ownership is a prefix, and exactly one domain owns a path.
4. **A touched contract path selects its consumers.** A service's `README.md` (its `## Interface`) or the source a consumer imports or spawns: moving the steward's README runs `vito/front-end`, whose cockpit consumes its `/api/v1` table. Rendering inputs — the `src/` a service is rendered from — select the host, because the host ships them.
5. **The contract group always runs** — the root pins that read across domains (this map, the enforcement inventory, the service-folder contract, the glossary structure, the path-level seam values, the scaffold payload, the AFK slice, the contract codes, the coverage map, the offline half of the docker smoke). A domain-only run still proves the change did not break what the other domains read.
6. **Exemptions are named, never silent** — `docs/`, `vito/README.md`, `vito/STORY.md`. A docs-only diff selects no domain, runs the contract group, and says both out loud.
7. **An unowned path fails the plan.** A new folder, a malformed `domains.json`, a base ref that does not resolve, or an empty contract group exits `1`. Scoping never turns "I don't know what this is" into "nothing to run".
8. **A domain whose toolchain is missing skips loudly, or fails under `--strict`.** The front-end's `node_modules` is the one such dependency today; its SKIP line carries the `npm ci` that fixes it. The exit vocabulary is verify-local's: `0` ran and passed, `1` failed or could not plan, `3` nothing could run.
9. **Suites run under `CI=true`, as the hosted runner runs them.** GitHub injects it for `test.yml`, so the one probe that skips outside CI (`#272`) legitimately skips for a developer and must run here — a mirror that skipped it would green a log the workflow refuses.

The domain table:

| Domain | Paths it owns | Contracts it publishes → consumers |
|--------|---------------|-----------------------------------|
| `host` | `bin/`, `scripts/`, `test/`, `.sandcastle/`, `.pi/`, `AGENTS.md`, `GLOSSARY.md`, `README.md`, `push.config.sh`, `.dockerignore`, `.gitignore` | none — the host consumes every service contract |
| `comment-gate` | `comment-gate/` | `comment-gate/README.md` → `host` |
| `credential-proxy` | `credential-proxy/` | `credential-proxy/README.md` → `host` |
| `afk-run` | `afk-run/` | `afk-run/README.md` → `host` |
| `herdr` | `herdr/` | `herdr/README.md` → `host` |
| `tui-run` | `tui-run/` | `tui-run/README.md` → `host` |
| `vmguard` | `vmguard/` | `vmguard/README.md` → `host` |
| `vito/front-end` | `vito/front-end/` | `vito/front-end/README.md`, `vito/front-end/src/contract/`, `vito/front-end/vendor-manifest.json` → no consumer yet (#516) |
| `vito/back-end` | `vito/back-end/` | `vito/back-end/README.md` → `vito/front-end` |
| `vito/orchestrator` | `vito/orchestrator/` | `vito/orchestrator/README.md`, `vito/orchestrator/spawn-one.mjs`, `vito/orchestrator/src/` → `vito/back-end` |

Two consequences worth stating, because they are the point of the reduction:

- **A landing runs `npm run verify -- --all`.** ADR-0033 makes the local mirror the floor, so the landing form is the whole tree. The scoped form is what a working edit pays while it is being developed, and `--all` is one flag away. The pre-push gate is unchanged: it carries the three blocking gates and never the suite (ADR-0041), so scoping the suite narrows no push.
- **A contract change is a loud event.** Editing a service's `## Interface` selects its consumers' suites in the same run, and the contract group re-derives the interface from the source. Nothing ratifies a contract edit by being skipped.

## `verify-local`'s exit vocabulary

The orchestrator invents exactly one convention and otherwise propagates:

- `0` — the step ran and passed
- `1` — the step ran and refused
- `3` — the step's tool is missing. This is the `--strict` hinge: a plain `npm run verify` records a **SKIP** with the tool's install line and stays green; `.githooks/pre-push` passes `--strict`, which turns the same condition into a **FAIL** — because with no hosted run there is no second chance at the other three steps
- `2` — usage error (`--only` naming an unknown step, a bad argument)

Each gate implementation keeps its own codes (the comment gate's `0/1/2`, gitleaks' and actionlint's own non-zero, the verdict script's `1`). verify-local only ever reads `0`, `1` and `3`.

## Accepted residuals

Documented, not fixed — the same class ADR-0033 records, plus the ones each gate's own header names:

- `git push --no-verify` skips layer 3 entirely, and nothing backstops it: this repo runs no server-side hooks.
- `git hash-object` / `git commit-tree` plumbing skips hooks; content staged by a script the agent executes is invisible to the extension (layer 2 still sees the content, layer 1 does not).
- a literal `-n` inside a quoted commit message trips the bypass block; quoted prose after `git` that contains a revision verb across newlines trips the revision-creating-command matcher. Both are harmless — reword and retry, or pass a body as a file (#123).
- a clone without `git config core.hooksPath .githooks` has no hook layers (2 and 4) at all — the extension, the launcher and the CI definitions still run.
- hosted Actions is usage-blocked on this private repo and `main` carries no protection or rulesets, so layer 4 may simply never run (ADR-0033).
- repowise and actionlint are not installed in the agent sandbox; the gates that need them are advisory or fail-closed there, which is why the taxonomy above names the floor per machine rather than globally.
- the scoped `suite` step trusts `domains.json`'s ownership: a prefix declared too narrowly leaves another domain's suite unrun for a diff that reaches it, and a contract whose consumer list is wrong escalates to nobody. The manifest is reviewed like the table beside it, the contract group still runs, and `--all` is the landing form.

## Index

ADRs [0016](../../docs/adr/0016-no-comments-in-code.md), [0032](../../docs/adr/0032-repowise-health-ratchet.md), [0033](../../docs/adr/0033-local-ci-mirror-is-the-floor.md), [0034](../../docs/adr/0034-gates-inventory-is-a-pinned-table.md), [0041](../../docs/adr/0041-a-floor-cell-is-a-falsifiable-claim.md), [0043](../../docs/adr/0043-verification-is-a-four-rung-ladder.md), [0044](../../docs/adr/0044-the-launcher-is-a-fifth-floor-token.md). Per-workflow definitions: [`.github/workflows/README.md`](../../.github/workflows/README.md). Policy prose: `AGENTS.md`'s agent-commit gate and code-comments sections. Tracker rules: `docs/agents/issue-tracker.md`. The pin: [`test/gatesmap.test.mjs`](../../test/gatesmap.test.mjs) — both directions, derived from the live wiring, so a new hook, workflow, verify-local step, npm gate script or landing gate cannot join undocumented.

## Reading rule

Enforcement first, then the thing enforced: this page → the row's wiring file → the ruling in its ADR → the owning suite. A gate named here that no file implements fails the pin; a hook, workflow, step or registered landing gate that this page does not name fails it too; a floor cell whose claim no wiring file backs fails it as well.
