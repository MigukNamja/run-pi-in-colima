# The domain map — one contract per service and container boundary

This map is the navigator's entry point into the architecture: every service and container boundary, one contract each, in a fixed shape. It is a table of contents, not a restatement — each contract's authority lives elsewhere, and the map links rather than repeats:

- `GLOSSARY.md` owns vocabulary and the mechanics of each named term.
- `docs/adr/NNNN-*.md` own decisions and their rationale.
- A service that lives in its own folder owns its contract in that folder's `README.md` — the four-section shape established by `credential-proxy/README.md` and enforced by `test/servicefolder.test.mjs` (`What crosses the seam`, `Invariants`, `Error modes`, `Index`). Where such a folder contract exists, the map's seam section is a one-liner plus a link; the folder is authoritative.
- Every repo path named here is tracked; verify any of them with `git ls-files --error-unmatch <path>`. Runtime state (logs, session files, markers, the outbox, the store) is machine-local and gitignored by design.

## The services

| # | Service | What it is | Owns |
|---|---------|------------|------|
| 1 | **Mac host** | The trusted machine. Launchers (`bin/afk.sh`, `bin/tui.sh`), the installer (`bin/init-repo.sh`), the launch gates (`bin/lib/envcheck.sh`, `bin/lib/keygate.sh`, `bin/lib/launcherlib.sh`), image build/freshness (`bin/lib/imagebuild.sh`, `bin/lib/pimirror.sh`), the AFK doctor (`bin/afk-doctor.sh`), the store writers (`bin/bootstrap-store.sh`, `bin/migrate-proxy-stage1.sh`), the credential-proxy store at `~/.sandcastle-secrets/` (machine-local, 0600, outside the repo), and the runner processes the launchers execute (`.sandcastle/main.mts` headless, `.sandcastle/tui.mts` interactive — with the herdr narrow broker and degraded ladder in-process). | Every credential at rest; all orchestration; all git merges land here. |
| 2 | **Colima VM / docker** | The Linux VM and docker daemon hosting every container: both sandbox images, the per-run `llmproxy` sidecar, the per-run docker networks. Per ADR-0020 the real trust boundary is the VM, not any single container. | Container lifetimes, networks, volumes; the Lima user-mode gateway (GLOSSARY) that NATs container dials to host loopback. |
| 3 | **Interactive sandbox container** | The TUI slice (ADR-0001): image `sandcastle:<repo>` rendered from `bin/lib/tpl/Dockerfile.tpl`. Full QoL image — pi, gh, the baked npm extensions, the scaffold's `.pi/` payload, tailscale (userspace), the baked credential helper. Driven by a human through `bin/tui.sh`. | The interactive pi session; its ephemeral tailnet node. |
| 4 | **AFK sandbox container** | The headless slice (ADR-0001, ADR-0003): image `sandcastle:<repo>-afk` rendered from `bin/lib/tpl/Dockerfile.afk.tpl`. Pruned stock posture — pi, gh, the credential helper, nothing else; no tailscale, no extensions; CMD `sleep infinity`. Driven by `bin/afk.sh`'s queue loop. | One ticket per session; the `afk/staging` branch inside the rw-mounted host tree. |
| 5 | **Model proxy (llmproxy)** | The per-run HAProxy sidecar (`.sandcastle/proxylifecycle.mjs` + `forwards.mjs`, tracked sources in `credential-proxy/src/`) plus the host-side store. Injects the host's copied provider set so provider keys never enter a sandbox. | Model-vendor egress for every sandbox run; the store's forwards chain (ADR-0020/0021/0024/0028). |
| 6 | **herdr** | The Mac-side TUI pane supervisor. Its in-container client is the repo-owned fork extension (`.sandcastle/.pi/extensions/herdr-agent-state.ts`, transport-only diff vs official); host-side, the narrow broker accepts its reports. | Pane lifecycle, agent rows, restore semantics (ADR-0005). |
| 7 | **GitHub** | Issues API and git over HTTPS — the only outbound services besides the model vendors (which sandboxes reach only through the model proxy). | The tracker and the remote history. |

## The code trees

Four trees map onto those services. Not "host vs container" — the scaffold tree deliberately straddles the seams, so each piece is placed where it runs.

| Tree | Paths | Where it runs | Notes |
|------|-------|---------------|-------|
| **Host tree** | `bin/` + `bin/lib/` | Mac host | Everything a human or launcher executes: launchers, installer, gates, build/freshness, doctor, store writers, the ship manifest. The launchers are *rendered from* `bin/lib/tpl/` at provision — never provisioned as sources (ADR-0004: launchers live in `bin/`, not `.sandcastle/`). |
| **Scaffold tree** | `.sandcastle/` | Both sides | The provisioned plumbing (`--clean` removes it wholesale). Host-side runner code the launchers execute: `main.mts`, `tui.mts`, `afkqueue.mjs`, `afksync.mjs`, `afklock.mjs`, `forwards.mjs`, `proxylifecycle.mjs`, `herdr-broker.mjs`, `herdr-ladder.mjs`, `herdr-working.mjs`. Container-side payload the images bake: `entrypoint.sh` (rendered from `bin/lib/tpl/entrypoint.sh.tpl`) and the `.pi/` tree (extensions — including the repo-owned herdr fork — and agent context). Tracked files here are sources or pinned rendered copies (the regeneration-parity and template-golden suites pin them); rendered Dockerfiles, `models.json`, logs and state are untracked. |
| **Image inputs** | `bin/lib/tpl/` | Mac host → baked into images | The committed audit sources for the sandbox images (`bin/lib/tpl/Dockerfile.tpl`, `bin/lib/tpl/Dockerfile.afk.tpl`, `bin/lib/tpl/entrypoint.sh.tpl`, `bin/lib/tpl/tui.mts.tpl`, `bin/lib/tpl/tui.sh.tpl`, `bin/lib/tpl/afk.sh.tpl`, `bin/lib/tpl/herdr-*.mjs.tpl`). The rendered Dockerfiles also COPY the tracked scaffold payload (`.sandcastle/entrypoint.sh`, `.sandcastle/.pi/`) at build time. |
| **Service folder** | `credential-proxy/`, `afk-run/` | Mac host → rendered into `.sandcastle/` | One folder per service, internally split into `src/` (tracked production sources), `test/` (their suites) and a root `README.md` (the service contract) — ADR-0028. `credential-proxy/`: `src/proxylifecycle.mjs`, `src/forwards.mjs`, `test/*.test.mjs`, the seam-3 contract. `afk-run/`: the AFK runner's host-side loop (`src/afkqueue.mjs`, `src/afksync.mjs`, `src/afklock.mjs`), `test/*.test.mjs`, the runner contract (ADR-0027). `bin/lib/shipmanifest.sh` (`shipmanifest_afk_source`) maps each module to its folder; `bin/lib/afkslice.sh` appends `src/` when it locates the source, and the rendered `.sandcastle/` copies are pinned byte-identical (`test/servicefolder.test.mjs`). Recipe for the next folder: `docs/specs/service-relocation.md` (ADR-0024/0028). |

## The seams

Six contracts. Five carry the four-section shape here; the model proxy has its folder contract and gets a link instead.

The path-level values every container boundary shares (the workspace bind target, the config stage, the session/outbox rels) declare once in `bin/lib/seamcontract.sh` (ADR-0025; design record `docs/specs/container-seam-contract.md`) — consumers read them as render values, wiring values, or run args, and never re-declare the literals.

### 1. Mac host → interactive sandbox container

#### What crosses the seam

- **rw bind mount:** the host repo tree at `/home/agent/workspace` — the sandbox works directly in the host tree; its commits land in it.
- **ro config mounts:** `models.json` + `advisor.json` at `/home/agent/.sandcastle-config/`, staged into `~/.pi/agent/` by the baked entrypoint wrapper at container start (config staging, ADR-0007).
- **ro skill + agent mounts:** `~/.agents/skills` → `/home/agent/.agents/skills`; the agent registry `~/.pi/agent/agents` → `/home/agent/.pi/agent/agents` (ADR-0009 — mounted, never baked or scaffolded).
- **env:** exactly the store's declared forwards (the forwardable vocabulary, ADR-0020/0022) plus a small passthrough base (`TERM`, `COLORTERM`, `TMUX_HOLD_SECS`, `TUI_NAME`) and the `HERDR_*` delivery set the runner mints per run (seam 4). No ambient inheritance: `planEnv` deletes declared-but-unsupplied names (delete-before-ambient-fill, ADR-0022), the runner deletes the capture names (ADR-0002), and the baked `pi-work` conditional unset closes the legacy ambient fallback for provider keys (#334).
- **network:** the per-run docker network with the `llmproxy` sidecar (model egress — seam 3).
- **the image and its baked payload:** entrypoint wrapper, `pi-work`, the CMD stop-path holder (ADR-0013), the github.com-only credential helper + SSH→HTTPS rewrites (ADR-0012), tailscaled userspace.
- **lifecycle:** the TUI runner creates and owns the container; the sandbox joins the tailnet as an ephemeral node (`pi-tui-<container id>`, optional `--name` label); a graceful `docker stop` lets the CMD holder log the node out.

#### Invariants

- Config is mounted, never baked — and never a build input (ADR-0007); the copied provider set is the host's whole provider list (ADR-0006).
- The container env is exactly *declared ∩ supplied* — nothing ambient survives (ADR-0002, ADR-0022).
- No raw `herdr.sock` in the container (ADR-0005; the herdr channel is seam 4).
- The tailnet never blocks pi; a graceful stop logs the node out instead of riding the ~30–60 min passive window (ADR-0013, D6); an abrupt death rides that window by design.
- Agent definitions come from the mounted registry only (ADR-0009).

#### Error modes

- Missing/invalid `models.json`, missing store, or a missing forward → the launcher preflight and the runner's guard refuse fast, naming the file and the remedy.
- Missing agents registry → loud warning, subagents degrade to the driving session (ADR-0009).
- Absent or placeholder tailscale authkey → fail-closed start.
- Stop-path degradation (missing `ts-trial`, missing `timeout`, hung teardown) → the passive window, never a hung stop (ADR-0013).

#### Index

ADRs 0002, 0006, 0007, 0009, 0012, 0013, 0022. Tests: `test/templategolden.test.mjs`, `test/agentsregistry.test.mjs`, `test/holdscript.test.mjs`, `test/tsname.test.mjs`, `test/interactiveslice.test.mjs`, `test/interactivebuild.test.mjs`, `test/envcheck.test.mjs`, `test/e2esmoke.test.mjs`. Code sides: host `bin/tui.sh` + `.sandcastle/tui.mts` (gates in `bin/lib/launcherlib.sh`); container `bin/lib/tpl/Dockerfile.tpl` + `bin/lib/tpl/entrypoint.sh.tpl` + the baked `.sandcastle/.pi/` payload.

### 2. Mac host → AFK sandbox container

#### What crosses the seam

- **rw bind mount:** the host main tree (the run commits to `afk/staging` inside it — which is why host-tree hygiene exists).
- **rw outbox mount:** `.sandcastle/outbox/` → `/home/agent/outbox` (ADR-0002 amendment, #356): the agent's only outbound channel.
- **env:** the store's forwards minus `TAILSCALE_AUTHKEY` (`main.mts` excludes it); `GH_TOKEN` is captured-then-deleted on the runner for the host-side `gh` subprocess (ADR-0002's #260/#337 order).
- **the prompt:** the ticket body, labels and comments embedded in the generated session prompt; the queue state; the run-marker contract (`.sandcastle/prompt.md`).
- **the image:** `sandcastle:<repo>-afk` — pruned stock (ADR-0003): no tailscale, no extensions, CMD `sleep infinity` (no stop-path holder; no tailnet identity to log out — ADR-0013, D5).
- **the boundary:** the end-of-run sync — `--ff-only`, the gated reconcile merge for a clean non-ff, close-implies-merged closure, `branch -d` only after landing (ADR-0014).
- **scheduling:** launchd/cron fire `bin/afk.sh`; `bin/afk-doctor.sh` answers "will it fire, and would it pass" using the launcher's own `--preflight` (ADR-0023).

#### Invariants

- One ticket per session; the launcher owns both tracker directions — the session never reads or writes the tracker (agent outbox, #356).
- The sync never stashes, resets, rebases or force-pushes; `afk/staging` is host-local and never reaches origin (ADR-0014).
- No ambient env (ADR-0002/0022); the image bakes no extensions (pruned stock, ADR-0003) and ships no tailscale binaries (D5, #219 — no tailnet identity at all).
- A dirty tracked host tree refuses the launch (the shared preflight, `bin/lib/afksync.sh --preflight`).
- The agent never closes its own issue (close-implies-merged, #260).

#### Error modes

- Preflight refusal → the named repair (commit, stash or discard the named files) — never a launch.
- Non-ff boundary → gated reconcile merge; a true conflict → the absorb protocol; a still-refused boundary → the merge-blocked bug, labeled by cause (ADR-0014).
- Scheduler not going to fire, or would refuse → the doctor's one-line DOWN/BLOCKED verdict names the exact repair (ADR-0023).
- Failed outbox post → the file is kept and the failure warned, so the evidence survives to the next pick (#356).

#### Index

ADRs 0002, 0003, 0014, 0022, 0023, 0027. Tests: `test/afkslice.test.mjs`, `afk-run/test/afkqueue.test.mjs`, `afk-run/test/afksyncrunner.test.mjs`, `afk-run/test/afklock.test.mjs`, `test/afkdoctor.test.mjs`, `test/regenerationparity.test.mjs`, `test/e2esmoke.test.mjs`. Code sides: host `bin/afk.sh` + `.sandcastle/main.mts` + `.sandcastle/afkqueue.mjs` + `.sandcastle/afksync.mjs` + `.sandcastle/afklock.mjs` + `bin/afk-doctor.sh`, runner-side contract [`afk-run/README.md`](../../afk-run/README.md); container `bin/lib/tpl/Dockerfile.afk.tpl` + `bin/lib/tpl/entrypoint.sh.tpl`.

### 3. Sandboxes → model proxy

HTTP(S) model traffic for the host's whole copied provider set flows through the per-run `llmproxy` sidecar; provider keys never enter a sandbox, and the sandbox's model baseUrl is the sidecar on its per-run network. **Contract of record: [`credential-proxy/README.md`](../../credential-proxy/README.md)** — the four-section shape this map mirrors. ADRs 0020, 0021, 0024, 0028; spec `docs/specs/install-refactor.md`; the seam's tests live in the folder's `test/` beside its `src/` (`credential-proxy/test/proxylifecycle.test.mjs`, `credential-proxy/test/forwards.test.mjs`) and the README's Index names the rest.

### 4. Sandboxes ↔ herdr

#### What crosses the seam

- **lifecycle reports only:** `pane.report_agent` / `pane.release_agent` frames (the two-method allowlist), authenticated by the per-run channel token. The container dials colima's pinned gateway (`192.168.5.2:<port>`, gvproxy NATs it to host loopback); the narrow broker binds `127.0.0.1` on an ephemeral port inside the TUI runner process.
- **the channel marker:** `.sandcastle/channel-state` on the shared bind mount — `dead <ts>` on the second consecutive failed dial, `ok <ts>` on the first successful redial; the one cross-boundary signal a dead channel can still emit.
- **restore semantics:** the restore argv (`docker start` + `docker exec` + `pi --session <in-container path>`) plus the host-side `agent_session` metadata — broker-owned (dual-path session mapping, ADR-0005).
- **delivery:** `HERDR_BROKER_ADDR` + `HERDR_BROKER_TOKEN` ride the launch env — per-run, never persisted.
- **debug (opt-in):** `HERDR_FORK_DEBUG` names a file on the shared bind mount; unset, not one byte is written.

#### Invariants

- Never raw `herdr.sock` in the container, never socat passthrough, never `0.0.0.0`/LAN binds, never persistent secrets (ADR-0005's standing scope boundary).
- The in-container client is the repo-owned fork, transport-only vs the official herdr integration: endpoint substitution, hello auth, session-ref strip, channel marker, opt-in debug log — nothing else (`.sandcastle/.pi/extensions/herdr-agent-state.ts`).
- The broker owns pane state: forced rewrites of `pane`/`source`/`agent`, forward-time `seq` rewrite, the fork-side + broker-side double strip of session/resume metadata — identity forgery, cross-pane reports and metadata smuggling are structurally impossible.
- A recovered broker rebinds the fork's exact baked addr:port (recovery rebind); the removal-keyed watchdog ends the listener at confirmed container removal.

#### Error modes

- Dead channel → marker `dead` → the degraded ladder engages (scrape tier); on recovery, quiescent handover back to the broker tier.
- A herdr restart kills the TUI and its panes — the next run is fresh (per-run token rotation is structural, not procedural).
- Supervisor restart → the in-container restore leg relaunches the conversation.

#### Index

ADR 0005; spec `docs/specs/secure-herdr-channel.md`. Tests: `test/herdrbroker.test.mjs`, `test/herdrladder.test.mjs`, `test/herdrrestore.test.mjs`, `test/herdrrelease.test.mjs`, `test/herdrworking.test.mjs`, `test/herdrdocs.test.mjs`. Code sides: host `.sandcastle/tui.mts` + `.sandcastle/herdr-broker.mjs` + `.sandcastle/herdr-ladder.mjs` + `.sandcastle/herdr-working.mjs` (rendered from `bin/lib/tpl/herdr-*.mjs.tpl`, executed in the TUI runner process); container `.sandcastle/.pi/extensions/herdr-agent-state.ts` (baked into the interactive image).

### 5. Sandboxes → GitHub

#### What crosses the seam

- **git over HTTPS to github.com:** the repo-scoped fine-grained PAT (`GH_TOKEN`) rides the store's forwards chain into the container env (ADR-0012, as amended by #357). The baked credential helper (`/usr/local/bin/git-credential-sandcastle`) answers `git credential fill` for `host=github.com` only; four system `insteadOf` rewrites map every SSH-shaped github.com URL to HTTPS.
- **`gh` (Issues API)** from interactive sessions.
- **from AFK sessions: neither direction** — the ticket is embedded in the prompt, the note is the outbox file the launcher posts with the captured host token, and closure happens at the landed boundary (close-implies-merged, #260) or one push later in CI (`.github/scripts/straggler-close.sh`). `afk/staging` never reaches origin.
- **nothing else:** no SSH transport anywhere (ADR-0012 superseded ADR-0008's deploy-key architecture whole).

#### Invariants

- One credential, repo-scoped and fine-grained — Issues: read and write, Contents: read and write (git push), Actions: read; the key gate pins the shape and the token kind taxonomy (ADR-0012 §4/§5, `bin/lib/keygate.sh`).
- The helper answers only github.com — a foreign remote fails fast instead of leaking the PAT.
- Token custody: rest in the store (0600, `~/.sandcastle-secrets/forwards.env`), container delivery only via the launch env (ADR-0020/0022), runner deletes closing the ambient layer (ADR-0002).
- The agent never closes its own issue; the launcher and the CI straggler are the only closers.

#### Error modes

- Under-scoped or wrong-kind token → the key gate refuses, printing the exact permission line to fix on the token page.
- Missing forward → the preflight refuses with the store remedy (`GH_TOKEN=value` in `forwards.env`).
- A boundary `gh` failure is fail-soft: the issue stays open and the next landing (or the CI straggler check) closes it — never a session failure once the merge has landed.
- A helper refusal or silent exit → git fails with its own error; `GIT_TERMINAL_PROMPT=0` keeps a non-interactive container from hanging.

#### Index

ADRs 0012, 0002, 0020, 0022 (ADR-0008 is retained only as the superseded record of the removed deploy-key era). Tests: `test/keygate.test.mjs`, `test/keygatephase.test.mjs`, `test/keygatescope.test.mjs`, `afk-run/test/afkqueue.test.mjs` (outbox + closure), `test/e2e/smoke.sh` (the live credential-matrix probes). Code sides: images `bin/lib/tpl/Dockerfile.tpl` + `bin/lib/tpl/Dockerfile.afk.tpl` (baked helper + rewrites); env `.sandcastle/forwards.mjs`; host `bin/lib/keygate.sh` + `.sandcastle/afkqueue.mjs` (outbox post, closure) + `.github/scripts/straggler-close.sh` (CI complement).

### 6. Provisioning and image build

#### What crosses the seam

- **one provisioning run** (`bin/init-repo.sh`) writes both slices and both launchers — mode choice is run-time only (ADR-0001 amendment): launchers rendered into `bin/` (ADR-0004), scaffold artifacts rendered into `.sandcastle/` from `bin/lib/tpl/` (templates are the installer's committed audit source and are never provisioned — the #61 rule), `models.json` = the whole copied provider set with loopback translation (ADR-0006), and `SETUP_ISSUE_TRACKER.md` per slice.
- **no secrets cross provisioning:** the store is machine-local (`~/.sandcastle-secrets/`, written by `bin/bootstrap-store.sh`, consumed from old `.env` files by `bin/migrate-proxy-stage1.sh`); key material is never committed, never a build arg, never an image input.
- **build-if-needed** (`bin/lib/imagebuild.sh`'s `image_ensure`): the ADR-0007 hash over the rendered Dockerfile (+ entrypoint) bytes, the pi-state freshness gate beside it (ADR-0011), the pinned render re-pinning the host's package versions in place at every provision and launch (ADR-0010), and the per-image smoke battery (`IMAGE_SMOKE`).
- **the shipped set:** `bin/lib/shipmanifest.sh` is the single owner of what provisioning ships and what `--clean` removes; service-folder sources render into `.sandcastle/` through its mapping (ADR-0024, `test/servicefolder.test.mjs`).
- **the interactive image's extra payload:** the tracked scaffold `.pi/` tree and `entrypoint.sh` COPY at build; the CMD holder and `pi-work` bake from the template.

#### Invariants

- Templates live only in the installer repo; provisioned repos receive rendered artifacts (and, since #153, the means to re-pin them in place — never the means to re-render).
- Config is never an image input (ADR-0007); the host package set *is* a build input, pinned at provision and launch (ADR-0010); pi-state drift forces a cache-defeating rebuild (ADR-0011).
- One provisioning writes both slices; the images coexist (ADR-0001).
- The shipped manifest is the removal list — stale enumerations in docs or headers are the drift class #152 closed.

#### Error modes

- Stale hash → rebuild; pi drift → forced rebuild; a render-stamp drift → the launchers refuse the file instead of building a stale-structure image.
- A missing store on an existing provision → the launch refuses (fail-closed, #357) — provisioning warns, launch-time enforces.
- An unreadable host provider set or a malformed `apiKey` reference → the installer refuses before provisioning, naming the provider and the value shape.

#### Index

ADRs 0001, 0004, 0006, 0007, 0009, 0010, 0011, 0024. Specs: `docs/specs/install-refactor.md`, `docs/specs/provider-generic-scaffold.md`, `docs/specs/service-relocation.md`. Tests: `test/imagebuild.test.mjs`, `test/imagetag.test.mjs`, `test/interactivebuild.test.mjs`, `test/afkslice.test.mjs`, `test/interactiveslice.test.mjs`, `test/render.test.mjs`, `test/templategolden.test.mjs`, `test/regenerationparity.test.mjs`, `test/compatroundtrip.test.mjs`, `test/modelsfile.test.mjs`, `test/pimirror.test.mjs`, `test/providerkeys.test.mjs`, `test/storebootstrap.test.mjs`, `test/servicefolder.test.mjs`, `test/shippedmanifest.test.mjs`, `test/init-repo-static.test.mjs`, `test/init-repo-behavior.test.mjs`. Code sides: host `bin/init-repo.sh` + `bin/lib/render.sh` + `bin/lib/imagebuild.sh` + `bin/lib/pimirror.sh` + `bin/lib/shipmanifest.sh` + `bin/lib/storebootstrap.sh` + `bin/lib/modelsfile.sh` + `bin/lib/providerkeys.sh`; images `bin/lib/tpl/`.

## Reading order for a new navigator

Services → code trees → the seams in numbered order. For depth, follow each seam's Index into its ADRs and tests; for vocabulary, `GLOSSARY.md`; for a service folder's contract, its README — never this map's summary of it.
