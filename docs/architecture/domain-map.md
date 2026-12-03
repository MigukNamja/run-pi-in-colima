# The domain map — one contract per service and container boundary

This map is the navigator's entry point into the architecture: every service and container boundary, one contract each, in a fixed shape. It is a table of contents, not a restatement — each contract's authority lives elsewhere, and the map links rather than repeats:

- `GLOSSARY.md` owns vocabulary and the mechanics of each named term.
- A service that lives in its own folder owns its contract in that folder's `README.md` — the five-section shape established by `credential-proxy/README.md` and pinned by `guards/servicefolder.test.mjs`: `What crosses the seam`, `Interface`, `Invariants`, `Error modes`, `Index`. `guards/servicefolder.test.mjs` enforces the shape (the `## Interface` heading joins its list with #402). Where such a folder contract exists, the map's seam section is a one-liner plus a link; the folder is authoritative.
- Every repo path named here is tracked; verify any of them with `git ls-files --error-unmatch <path>`. Runtime state (logs, session files, markers, the outbox, the store) is machine-local and gitignored by design.

## The services

| # | Service | What it is | Owns |
|---|---------|------------|------|
| 1 | **Mac host** | The trusted machine. Launchers (`bin/afk.sh`, `bin/tui.sh`), the installer (`bin/init-repo.sh`), the launch gates (`bin/lib/envcheck.sh`, `bin/lib/keygate.sh`, `bin/lib/launcherlib.sh`), image build/freshness (`bin/lib/image/imagebuild.sh`, `bin/lib/image/pimirror.sh`), the AFK doctor (`bin/afk-doctor.sh`), the store writers (`bin/bootstrap-store.sh`, `bin/migrate-proxy-stage1.sh`), the credential-proxy store at `~/.sandcastle-secrets/` (machine-local, 0600, outside the repo), and the runner processes the launchers execute (`.sandcastle/main.mts` headless; the interactive TUI runner, rendered from `tui-run/src/tui.mts.tpl` — folder `tui-run/` — with the herdr narrow broker and degraded ladder in-process, and the container resource guard `vmguard/src/vmguard.mjs` — folder `vmguard/`). | Every credential at rest; all orchestration; all git merges land here. |
| 2 | **Colima VM / docker** | The Linux VM and docker daemon hosting every container: both sandbox images, the per-run `llmproxy` sidecar, the per-run docker networks. The real trust boundary is the VM, not any single container. | Container lifetimes, networks, volumes; the Lima user-mode gateway (GLOSSARY) that NATs container dials to host loopback. |
| 3 | **Interactive sandbox container** | The TUI slice: image `sandcastle:<repo>` rendered from `bin/lib/slice/tpl/Dockerfile.tpl`. Full QoL image — pi, gh, the baked npm extensions, the scaffold's `.pi/` payload, tailscale (userspace), the baked credential helper. Driven by a human through `bin/tui.sh`. | The interactive pi session; its ephemeral tailnet node. |
| 4 | **AFK sandbox container** | The headless slice: image `sandcastle:<repo>-afk` rendered from `bin/lib/slice/tpl/Dockerfile.afk.tpl`. pi, gh, the credential helper, nothing else; no tailscale, no extensions; CMD `sleep infinity`. Driven by `bin/afk.sh`'s queue loop. | One ticket per session; the `afk/staging` branch inside the rw-mounted host tree. |
| 5 | **Model proxy (llmproxy)** | The per-run HAProxy sidecar (`.sandcastle/proxylifecycle/proxylifecycle.mjs` + `forwards.mjs`, tracked sources in `credential-proxy/src/`) plus the host-side store. Injects the host's copied provider set so provider keys never enter a sandbox. | Model-vendor egress for every sandbox run; the store's forwards chain. |
| 6 | **herdr** | The Mac-side TUI pane supervisor. Its in-container client is the repo-owned fork extension (`.sandcastle/.pi/extensions/herdr-agent-state.ts`, transport-only diff vs official); host-side, the narrow broker accepts its reports. | Pane lifecycle, agent rows, restore semantics; folder `herdr/` — `src/` (broker, ladder, bridge), `test/`, the seam-4 contract README. |
| 7 | **GitHub** | Issues API and git over HTTPS — the only outbound services besides the model vendors (which sandboxes reach only through the model proxy). | The tracker and the remote history. |

## The code trees

Four trees map onto those services. Not "host vs container" — the scaffold tree deliberately straddles the seams, so each piece is placed where it runs.

| Tree | Paths | Where it runs | Notes |
|------|-------|---------------|-------|
| **Host tree** | `bin/` + `bin/lib/` | Mac host | Everything a human or launcher executes: launchers, installer, gates, build/freshness, doctor, store writers, the ship manifest. The launchers are *rendered from* `bin/lib/slice/tpl/` at provision — never provisioned as sources (launchers live in `bin/`, not `.sandcastle/`). |
| **Scaffold tree** | `.sandcastle/` | Both sides | The provisioned plumbing (`--clean` removes it wholesale). Host-side runner code the launchers execute: `main.mts`, `afkqueue.mjs`, `afksync.mjs`, `afklock.mjs`, `forwards.mjs`, `proxylifecycle/proxylifecycle.mjs`, `herdr-broker.mjs` and its `herdr-broker-*.mjs` siblings, `herdr-ladder.mjs`, `herdr-working.mjs` (rendered from `herdr/src/`), `tui.mts` (rendered from `tui-run/src/tui.mts.tpl`) and `vmguard.mjs` (copied from `vmguard/src/`) — those are the pinned rendered copies of their service folders. Container-side payload the images bake: `entrypoint.sh` (rendered from `bin/lib/slice/tpl/entrypoint.sh.tpl`) and the `.pi/` tree (extensions — including the repo-owned herdr fork — and agent context). Tracked files here are sources or pinned rendered copies (the regeneration-parity and template-golden suites pin them); rendered Dockerfiles, `models.json`, logs and state are untracked. |
| **Image inputs** | `bin/lib/slice/tpl/` | Mac host → baked into images | The committed audit sources for the sandbox images (`bin/lib/slice/tpl/Dockerfile.tpl`, `bin/lib/slice/tpl/Dockerfile.afk.tpl`, `bin/lib/slice/tpl/entrypoint.sh.tpl`, `bin/lib/slice/tpl/tui.sh.tpl`, `bin/lib/slice/tpl/afk.sh.tpl`). The rendered Dockerfiles also COPY the tracked scaffold payload (`.sandcastle/entrypoint.sh`, `.sandcastle/.pi/`) at build time. |
| **Service folder** | `credential-proxy/`, `afk-run/`, `herdr/`, `tui-run/`, `vmguard/` | Mac host → rendered into `.sandcastle/` | One folder per service, internally split into `src/` (tracked production sources), `test/` (their suites) and a root `README.md` (the service contract).  `credential-proxy/`: `src/proxylifecycle/proxylifecycle.mjs`, `src/forwards.mjs`, `test/*.test.mjs`, the seam-3 contract. `afk-run/`: the AFK runner's host-side loop (`src/afkqueue.mjs`, `src/afksync.mjs`, `src/afklock.mjs` — plus the shell-side `src/sandbox-setup.sh`, the body the sandbox setup hook runs one-line from the worktree, #524), `test/*.test.mjs`, the runner contract. `herdr/`: the herdr pane service's host-side reporting plane (`src/herdr-broker.mjs` — a thin entry over its `src/herdr-broker-*.mjs` siblings, one per gate (#409; the map is in `herdr/README.md`), plus `src/herdr-ladder.mjs`, `src/herdr-working.mjs` — rendered into `.sandcastle/` by `bin/lib/slice/interactiveslice.sh`'s render step, not the AFK ship copy), `test/*.test.mjs`, the seam-4 contract. `tui-run/`: the interactive TUI runner (`src/tui.mts.tpl` — the template is the tracked production source, the first rendered-with-placeholders one; `.sandcastle/tui.mts` is the rendered artifact, pinned *render-equivalent* rather than byte-identical), `test/*.test.mjs`, the seam-1 contract. `vmguard/`: the host-side container resource guard (`src/vmguard.mjs` — caps every sandbox container on the run's docker network at 6 GiB through a live `docker update`, and samples `docker stats` into `.sandcastle/logs/vmguard.log`; rendered into `.sandcastle/` by `bin/lib/slice/interactiveslice.sh` and shipped to the AFK slice by `AFK_MODULES_SHIPPED`, started by both runners — the interactive wiring beside its proxy lifecycle, the AFK wiring beside `startProxyLifecycle()` in the generated `main.mts`), `test/*.test.mjs`, the seam-2 contract. `bin/lib/slice/shipmanifest.sh` (`shipmanifest_service_source`, with a branch per folder) maps each module to its folder; the AFK slice appends `src/` when it locates the source, and the rendered `.sandcastle/` copies are pinned (`guards/servicefolder.test.mjs`: byte-identical, render-equivalence for the placeholder-carrying source). Recipe for the next folder: `docs/specs/service-relocation.md`. `vito/cezar-image/` (#1067) is a Vito service folder of the same shape: the Cezar container image's `Dockerfile`, pinned-sha build script and entrypoint, with the contract in its README. `vito/cezar-launch/` (#1068) is the host launcher beside it: the bare-or-container mode rule, the Keychain key handoff and the container's explicit mounts. |
| **Host-only folder** | `comment-gate/`, `scanners/` | Mac host only, never shipped | Dev-tooling folders the hooks and the push gate invoke, split like a service folder (`src/`, `test/`, `README.md`) but census-pinned by `HOST_ONLY_FOLDERS` in `bin/lib/slice/shipmanifest.sh`. `scanners/` holds the code scanners `ccnscan`, `graphscan` and `prefixscan` (#992). |

## The seams

Six contracts. Four carry the four-section shape here (no folder, so no `## Interface`); the interactive runner and the model proxy have folder contracts and get links instead.

The path-level values every container boundary shares (the workspace bind target, the config stage, the session/outbox rels) declare once in `bin/lib/seamcontract.sh` (pinned by `bin/lib/test/seamcontract.test.mjs`) — consumers read them as render values, wiring values, or run args, and never re-declare the literals.

Where both sandbox seams put the workspace matters to an agent reasoning about "the human's machine": the container mounts the host main tree at that target, so the tree a session commits in **is** the human's tree — one git dir, one HEAD. A step handed back as "run this on your Mac" is therefore usually already done where the agent stands, and "their tree is behind" is a claim about a tree the agent can read itself (AGENTS.md's handoff precondition).

### 1. Mac host → interactive sandbox container

The seam's host-side runner — the interactive TUI wrapper (`.sandcastle/tui.mts`, rendered from `tui-run/src/tui.mts.tpl`) that creates and owns the container, wraps the pi session in tmux, stages the mounts, gates the env and owns the graceful stop path — lives in the `tui-run/` folder: its runner-half contract is [`tui-run/README.md`](../../tui-run/README.md); the path-level values are `bin/lib/seamcontract.sh`, pinned by `bin/lib/test/seamcontract.test.mjs` (the provisioning half — image build, baked payload, config/registry staging — is seam 6's).

### 2. Mac host → AFK sandbox container

#### What crosses the seam

- **rw bind mount:** the host main tree (the run commits to `afk/staging` inside it — which is why host-tree hygiene exists, and why a commit the agent makes is already in the human's tree).
- **rw outbox mount:** `.sandcastle/outbox/` → `/home/agent/outbox`: the agent's only outbound channel.
- **env:** the store's forwards minus `TAILSCALE_AUTHKEY` (`main.mts` excludes it); `GH_TOKEN` is captured-then-deleted on the runner for the host-side `gh` subprocess (the #260/#337 order).
- **the prompt:** the ticket body, labels and comments embedded in the generated session prompt; the queue state; the run-marker contract (`.sandcastle/prompt.md`).
- **the image:** `sandcastle:<repo>-afk`: no tailscale, no extensions, CMD `sleep infinity` (no stop-path holder; no tailnet identity to log out — D5).
- **the boundary:** the end-of-run sync — `--ff-only`, the gated reconcile merge for a clean non-ff, close-implies-merged closure, `branch -d` only after landing.
- **scheduling:** launchd/cron fire `bin/afk.sh`; `bin/afk-doctor.sh` answers "will it fire, and would it pass" using the launcher's own `--preflight`.

#### Invariants

- One ticket per session; the launcher owns both tracker directions — the session never reads or writes the tracker (agent outbox, #356).
- The sync never stashes, resets, rebases or force-pushes; `afk/staging` is host-local and never reaches origin.
- No ambient env; the image bakes no extensions and ships no tailscale binaries (D5, #219 — no tailnet identity at all).
- A dirty tracked host tree refuses the launch (the shared preflight, `bin/lib/afksync.sh --preflight`).
- The agent never closes its own issue (close-implies-merged, #260).

#### Error modes

- Preflight refusal → the named repair (commit, stash or discard the named files) — never a launch.
- Non-ff boundary → gated reconcile merge; a true conflict → the absorb protocol; a still-refused boundary → the merge-blocked bug, labeled by cause.
- Scheduler not going to fire, or would refuse → the doctor's one-line DOWN/BLOCKED verdict names the exact repair.
- Failed outbox post → the file is kept and the failure warned, so the evidence survives to the next pick (#356).

#### Index

Tests: `bin/lib/test/afkslicebuild.test.mjs`, `bin/lib/test/afkslicedockerfile.test.mjs`, `bin/lib/test/afkslicelabel.test.mjs`, `bin/lib/test/afkslicemainmts.test.mjs`, `bin/test/afkslice.test.mjs`, `afk-run/test/afkqueue.test.mjs`, `afk-run/test/afksyncrunner.test.mjs` (plus its `afksyncrunner-*.test.mjs` siblings), `afk-run/test/lock/afklock.test.mjs` (plus its `afklock-*.test.mjs` siblings), `bin/test/afkdoctor.test.mjs`, `guards/regenerationparity.test.mjs`, `test/e2esmoke/e2esmoke.test.mjs`, `test/e2esmoke/e2esmoke-ambient.test.mjs`, `test/e2esmoke/e2esmoke-controlflow.test.mjs`, `test/e2esmoke/e2esmoke-dockerabsent.test.mjs`, `test/e2esmoke/e2esmoke-probes.test.mjs`, `test/e2esmoke/e2esmoke-reprovision.test.mjs`. Code sides: host `bin/afk.sh` + `.sandcastle/main.mts` + `.sandcastle/afkqueue.mjs` + `.sandcastle/afksync.mjs` + `.sandcastle/afklock.mjs` + `bin/afk-doctor.sh`, runner-side contract [`afk-run/README.md`](../../afk-run/README.md); container `bin/lib/slice/tpl/Dockerfile.afk.tpl` + `bin/lib/slice/tpl/entrypoint.sh.tpl`.

### 3. Sandboxes → model proxy

HTTP(S) model traffic for the host's whole copied provider set flows through the per-run `llmproxy` sidecar; provider keys never enter a sandbox, and the sandbox's model baseUrl is the sidecar on its per-run network. **Contract of record: [`credential-proxy/README.md`](../../credential-proxy/README.md)** — the five-section folder contract this map defers to. Spec `docs/specs/install-refactor.md`; the seam's tests live in the folder's `test/` beside its `src/` (`credential-proxy/test/proxylifecycle/proxylifecycle.test.mjs`, `credential-proxy/test/forwards.test.mjs`) and the README's Index names the rest.

### 4. Sandboxes ↔ herdr

The herdr pane service's host-side reporting plane (the narrow broker, the degraded ladder, the session-freshness bridge — `.sandcastle/herdr-broker.mjs`, `.sandcastle/herdr-ladder.mjs`, `.sandcastle/herdr-working.mjs`, rendered from `herdr/src/`) lives in the `herdr/` folder: its contract — what crosses, invariants, error modes, index — is `herdr/README.md`; spec `docs/specs/secure-herdr-channel.md`. The container holds `HERDR_BROKER_TOKEN` by design: `docs/architecture/herdr-broker-token.md`.

### 5. Sandboxes → GitHub

#### What crosses the seam

- **git over HTTPS to github.com:** the repo-scoped fine-grained PAT (`GH_TOKEN`) rides the store's forwards chain into the container env. The baked credential helper (`/usr/local/bin/git-credential-sandcastle`) answers `git credential fill` for `host=github.com` only; four system `insteadOf` rewrites map every SSH-shaped github.com URL to HTTPS.
- **`gh` (Issues API)** from interactive sessions.
- **from AFK sessions: neither direction** — the ticket is embedded in the prompt, the note is the outbox file the launcher posts with the captured host token, and closure happens at the landed boundary (close-implies-merged, #260), at the next pick when a landed ticket is still open and `ready-for-agent` (#873), or one push later in CI (`.github/scripts/straggler-close.sh`). `afk/staging` never reaches origin.
- **nothing else:** no SSH transport anywhere.

#### Invariants

- One credential, repo-scoped and fine-grained — Issues: read and write, Contents: read and write (git push), Actions: read; the key gate pins the shape and the token kind taxonomy (`bin/lib/keygate.sh`).
- The helper answers only github.com — a foreign remote fails fast instead of leaking the PAT.
- Token custody: rest in the store (0600, `~/.sandcastle-secrets/forwards.env`), container delivery only via the launch env, runner deletes closing the ambient layer.
- The agent never closes its own issue; the launcher (at the landed boundary and at the pick) and the CI straggler are the only closers.

#### Error modes

- Under-scoped or wrong-kind token → the key gate refuses, printing the exact permission line to fix on the token page.
- Missing forward → the preflight refuses with the store remedy (`GH_TOKEN=value` in `forwards.env`).
- A boundary `gh` failure is fail-soft: the issue stays open and the next landing, the next pick (#873) or the CI straggler check closes it — never a session failure once the merge has landed.
- A helper refusal or silent exit → git fails with its own error; `GIT_TERMINAL_PROMPT=0` keeps a non-interactive container from hanging.

#### Index

Tests: `bin/lib/test/keygate/keygate-refusal.test.mjs`, `bin/lib/test/keygate/keygate-models.test.mjs`, `bin/lib/test/keygate/keygate-launch.test.mjs`, `bin/lib/test/keygate/keygate-lockstep.test.mjs`, `bin/test/keygatephase.test.mjs`, `bin/lib/test/keygatescope.test.mjs`, `afk-run/test/afkqueue.test.mjs` (outbox + closure), `test/e2e/smoke.sh` (the live credential-matrix probes). Code sides: images `bin/lib/slice/tpl/Dockerfile.tpl` + `bin/lib/slice/tpl/Dockerfile.afk.tpl` (baked helper + rewrites); env `.sandcastle/forwards.mjs`; host `bin/lib/keygate.sh` + `.sandcastle/afkqueue.mjs` (outbox post, closure) + `.github/scripts/straggler-close.sh` (CI complement).

### 6. Provisioning and image build

#### What crosses the seam

- **one provisioning run** (`bin/init-repo.sh`) writes both slices and both launchers — mode choice is run-time only: launchers rendered into `bin/`, scaffold artifacts rendered into `.sandcastle/` from `bin/lib/slice/tpl/` (templates are the installer's committed audit source and are never provisioned — the #61 rule), `models.json` = the whole copied provider set with loopback translation, and `SETUP_ISSUE_TRACKER.md` per slice.
- **no secrets cross provisioning:** the store is machine-local (`~/.sandcastle-secrets/`, written by `bin/bootstrap-store.sh`, consumed from old `.env` files by `bin/migrate-proxy-stage1.sh`); key material is never committed, never a build arg, never an image input.
- **build-if-needed** (`bin/lib/image/imagebuild.sh`'s `image_ensure`): the content hash over the rendered Dockerfile (+ entrypoint) bytes, the pi-state freshness gate beside it, the pinned render re-pinning the host's package versions in place at every provision and launch, and the per-image smoke battery (`IMAGE_SMOKE`).
- **the shipped set:** `bin/lib/slice/shipmanifest.sh` is the single owner of what provisioning ships and what `--clean` removes; service-folder sources render into `.sandcastle/` through its mapping (`guards/servicefolder.test.mjs`).
- **the interactive image's extra payload:** the tracked scaffold `.pi/` tree and `entrypoint.sh` COPY at build; the CMD holder and `pi-work` bake from the template.

#### Invariants

- Templates live only in the installer repo; provisioned repos receive rendered artifacts (and, since #153, the means to re-pin them in place — never the means to re-render).
- Config is never an image input; the host package set *is* a build input, pinned at provision and launch; pi-state drift forces a cache-defeating rebuild.
- One provisioning writes both slices; the images coexist.
- The shipped manifest is the removal list — stale enumerations in docs or headers are the drift class #152 closed.

#### Error modes

- Stale hash → rebuild; pi drift → forced rebuild; a render-stamp drift → the launchers refuse the file instead of building a stale-structure image.
- A missing store on an existing provision → the launch refuses (fail-closed, #357) — provisioning warns, launch-time enforces.
- An unreadable host provider set or a malformed `apiKey` reference → the installer refuses before provisioning, naming the provider and the value shape.

#### Index

Specs: `docs/specs/install-refactor.md`; the move recipe is the "Relocating a service" section at the end of this map. Tests: `bin/lib/image/test/imagebuild.test.mjs`, `bin/lib/test/imagetag.test.mjs`, `bin/lib/image/test/interactivebuild.test.mjs`, `bin/lib/test/afkslicebuild.test.mjs`, `bin/lib/test/afkslicedockerfile.test.mjs`, `bin/lib/test/afkslicelabel.test.mjs`, `bin/lib/test/afkslicemainmts.test.mjs`, `bin/test/afkslice.test.mjs`, `bin/lib/test/interactiveslice.test.mjs`, `bin/lib/test/render.test.mjs`, `guards/templategolden.test.mjs`, `guards/regenerationparity.test.mjs`, `test/compatroundtrip.test.mjs`, `test/compatroundtrip-fixture.test.mjs`, `test/compatroundtrip-preflight.test.mjs`, `bin/lib/test/modelsfile.test.mjs`, `bin/lib/image/test/pimirror/pimirror-version.test.mjs`, `bin/lib/image/test/pimirror/pimirror-refresh.test.mjs`, `bin/lib/image/test/pimirror/pimirror-hostpkgs.test.mjs`, `bin/lib/image/test/pimirror/pimirror-drift.test.mjs`, `bin/lib/test/providerkeys/providerkeys-parse.test.mjs`, `bin/lib/test/providerkeys/providerkeys-modelref.test.mjs`, `bin/lib/test/providerkeys/providerkeys-translate.test.mjs`, `bin/lib/test/providerkeys/providerkeys-wiring.test.mjs`, `bin/lib/test/storebootstrap.test.mjs`, `guards/servicefolder.test.mjs`, `guards/shippedmanifest.test.mjs`, `bin/test/init-repo-static.test.mjs`, `bin/test/init-repo-behavior.test.mjs`. Code sides: host `bin/init-repo.sh` + `bin/lib/slice/render.sh` + `bin/lib/image/imagebuild.sh` + `bin/lib/image/pimirror.sh` + `bin/lib/slice/shipmanifest.sh` + `bin/lib/storebootstrap.sh` + `bin/lib/modelsfile.sh` + `bin/lib/providerkeys.sh`; images `bin/lib/slice/tpl/`.

## Reading order for a new navigator

Services → code trees → the seams in numbered order. For depth, follow each seam's Index into its specs and tests; for vocabulary, `GLOSSARY.md`; for a service folder's contract, its README — never this map's summary of it. For enforcement — what refuses a commit, a push or a landing, in which layer, with which exit code — [`gates.md`](gates.md) is the index. That is the order this section fixes: this map first, then a service folder's `README.md` (its contract, `## Interface` included), then that service's owning suites — source last. `AGENTS.md` points here for it rather than restating it, so this section is the one to amend when the order changes.

## Relocating a service

The order of operations for moving a service into its own folder; the guard named in each step goes red when the step is missed.

Before any file moves:

1. State the earlier location ruling the move supersedes, in the ticket and the commit message, before any file moves.
2. Land any shared-authority change the move depends on first, red-first (the shipped-module list in `bin/lib/slice/shipmanifest.sh` for #366).
3. Decide the exclusions explicitly and record the reason: shared gates, `bin/` remedies and machine-local data stay where they are.
4. Copy sources byte-identically into `<folder>/src/` and move their suites into `<folder>/test/` (`guards/servicefolder.test.mjs`).
5. Write `<folder>/README.md` with the five contract sections; `## Interface` names every module file in `src/` (`guards/servicefolder-interface.test.mjs`).
6. Add one branch to `shipmanifest_service_source` naming the folder; verbatim modules join `AFK_MODULES_SHIPPED` (answered by `shipmanifest_afk_source`), rendered ones `RENDERED_SERVICE_MODULES`, and a placeholder-carrying source keeps its `.tpl` suffix inside `src/`.
7. Keep the tracked `.sandcastle/<module>` copies as rendered artifacts: byte-identical for copied modules (`guards/servicefolder-twins.test.mjs`), render-equivalent against `harness/fixtures/templates/` for `.tpl` sources.
8. Add the folder's explicit `"<folder>/test/*.test.mjs"` glob to `package.json`, never a recursive one (`.github/scripts/test/testglob.test.mjs`).
9. Repoint test imports, then grep the old path in the coverage map's owner derivation, the census tables and any launch-refusal path list.
10. Run the offline suite, then macOS CI, then `RPI_E2E=1 bash test/e2e/smoke.sh` on a docker host (the human's step), then re-provision with `bin/init-repo.sh . --skip-build`.

Establish a green host suite before the move starts: the first move's eight follow-up waves were host-portability fixtures, not the relocation.
