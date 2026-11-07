# Vito — the story, the reference, and what to chart next

*This document is the brief plus a pinned reference and a plan of exploration. It is not the
implementation plan. Every claim below carries one of four labels:*

- **Decided** — a choice already made, by the requester or by an ADR in this repo.
- **Observed** — read from a file or a repository at a named version; cited.
- **Hypothesis** — a candidate direction, to be validated by a named prototype or measurement.
- **Open** — a question this document deliberately leaves to the wayfinder pass.

---

## 1. The name

Vito is named for Don Vito Corleone — the head of a family. Not the man who cooks, not the man who
runs the kitchen, not the man who inspects the plates on their way out. The man every crew answers
to: the one who hears from all of them, decides what each crew does tonight, and whose word is the
only reason a crew moves at all.

This repo is the business the family runs — my **software factory**, my Michelin Restaurant. The
restaurant already exists and it already cooks: tickets come in, agent crews work them in sandboxes,
work comes out, and the house's own rules decide what counts as landed. What does not exist is the
**head of the family**: one place with the whole family's picture, one table where the Don hears from
every crew and says what happens next.

Vito is that head. It is a family of agents, and Vito is the one they answer to.

The three parts, named once and used throughout:

| Part | Folder | What it is |
|---|---|---|
| **the table** | `vito/front-end/` | what the boss looks at: the cockpit |
| **the steward** | `vito/back-end/` | the single source of truth about state |
| **the consigliere** | `vito/orchestrator/` | the only part that makes the factory move |

All three folders are empty today. Nothing in this document has been built.

---

## 2. The pin: Cezar is the main reference

**Decided (requester, 2026-11-07).** [`open-mercato/cezar`](https://github.com/open-mercato/cezar)
is Vito's main reference. Nine reasons, in the requester's own framing — the right-hand column is
this session's evidence, not the requester's claim:

| # | Why it is the reference | Evidence |
|---|---|---|
| a | Clean, simple UI | **Observed (screenshots only), not executed.** `docs/screenshots/*` in the repo: task list, live run, variants, workflow builder, dashboard. Quality is the requester's judgment, and it stays a judgment until we open it ourselves. |
| b | Seems to support agents running remotely (other machine or cloud) | **Corrected below (§3.2).** What cezar supports is *the cockpit* reached remotely, and cezar itself hosted on a VPS/cloud box. Agents always run where the cezar server runs. |
| c | Fully responsive; start and review tasks from your phone | **Observed (documented claim, README §Features + `docs/screenshots/mobile-*.png`)**, not executed on a phone. |
| d | Every task gets its own git worktree; several agents at once; extra tasks queue | **Observed** in `docs/reference.md` and, at source level, in the prior survey (`docs/research/vito-prior-art.md` §5.6: `RunManager` queue behind a workspace-wide `maxParallel`, `queueWatchdog` + `rescueStalledQueue` at `packages/cezar/src/workflows/run.ts`). |
| e | Workspace dashboard: what needs you, what is running, what finished, across projects | **Observed (documented).** One `cezar serve` hosts every repo (`docs/reference.md`). |
| f | Reported cost and token usage by project in **Usage & cost** | **Observed (documented).** Per-backend: Cursor reports no usage at all, and cezar says so. For our runtime: pi messages carry `usage.cost` (`pi` docs `message-types.md`) — so pi runs can feed this. |
| g | Recurring work, and tasks launched from GitHub / supported tracker events, in **Automations** | **Observed (documented).** `.ai/cezar/automations.json`; GitHub triggers; Jira/Linear triggers; `dispatch`/`agent`/`workflow`/`notify.webhook` nodes in workflow YAML. |
| h | Agents delegate independent work to child tasks, each in its own worktree, reports return to the parent session | **Observed (documented + prior source read).** Parent limited to four children in flight; children share the parent's budget; nothing auto-merges. |
| i | UI support for GitHub Issues | **Observed (documented).** Reads issues/PRs through the user's logged-in `gh`; picks the right host per repo (github.com, `*.ghe.com`, `GH_HOST`); list rows may omit `body` and clients must hydrate from `/api/v1/github/comments/:kind/:number`. |

**Evidence base pinned for this document:**

- Repository: `open-mercato/cezar`, `main` at **`a0e39453bce53fd800ece924e7898d269be69bbe`** (2026-11-07), MIT, ★959 at that date (a number, not a criterion).
- Files read in full this session, from that revision: `README.md`, `docs/reference.md` (1,300 lines), `docs/server-install/ubuntu-vps.md`, `docs/issue-trackers.md`.
- Files **not** read this session, only cited from the earlier survey: the `packages/cezar` source tree. Line count of `packages/cezar/src/workflows/run.ts` re-verified this session: **10,059 lines / 528,298 bytes** at that sha.
- Nothing was cloned, built or executed. Every cezar claim below is a documentation or metadata claim.

**What the pin means, precisely.** Cezar is the reference for *shape and vocabulary* — the task
as the unit, the worktree per task, the read-only index the cockpit reads, the queue behind a
ceiling, the parent-parks-as-monitor delegation, the inbox-style workspace dashboard. It is **not**
the reference for *isolation or credentials*, because it has a different and weaker posture there
than this factory already has (§4).

---

## 3. What cezar actually is (observed)

### 3.1 The three parts, mapped

| Vito part | Cezar's part | Where |
|---|---|---|
| the table | the cockpit — React 19 SPA (`packages/web`) + Tauri desktop wrapper (`packages/desktop`), served at `http://localhost:4321` (front-end stack from the prior survey's `package.json` read, not re-read today) | `packages/web/src` |
| the steward | **no database**: plain files — `.ai/cezar/` per project, `~/.cezar/` for global config, secrets, usage windows, agent temp dirs — plus an HTTP API under `/api/v1` and a zod schema package. Its documented route shape is the vocabulary worth borrowing: `GET/POST /runs`, `GET /runs/:id`, `POST /runs/:id/{cancel,messages,continue,archive}`, `GET /automations` | `packages/contract/src`, `packages/cezar/src/server/*-api.ts` (framework not verified this session) |
| the consigliere | `RunManager` — one supervisor owning the store, the queue and dispatch; agent CLIs spawned as child processes | `packages/cezar/src/workflows/run.ts`, `src/dispatch/engine.ts` (from the prior survey's source read; today only the line count was re-verified) |

### 3.2 What cezar does *not* do (each one matters for us)

**Scope of these absences:** taken from the pinned documentation and metadata as read (`README.md`,
`docs/reference.md`, `docs/server-install/ubuntu-vps.md`, `docs/issue-trackers.md` at `a0e3945`) plus
the prior survey's source read. Absence claims are therefore *documentation-scope* unless marked
otherwise; a source search is research item R1. The read of `dispatch/engine.ts` today is the only
source I verified myself.

1. **It is not sandboxed.** Cezar runs as your user on your laptop or VPS. Workflows run agent CLIs
   and shell `checks` directly; its own documentation draws the line: the environment cezar builds
   for a check "is not an OS isolation boundary" (`docs/reference.md`, tracker-capability section).
   Its only process containment is *reaping*: on settle it kills leftover processes carrying that
   task's `CEZ_TASK_ID` (SIGTERM, then SIGKILL), Linux/macOS only (`CEZ_TASK_PROCESS_REAP`).
   → **Observed. Our factory is the opposite: no agent runs on the host — every agent is inside a
   sandbox container, and the host only supervises.**
2. **"Remote" means the cockpit, not the crew.** `server-install --platform ubuntu-vps` puts cezar
   itself on a VPS and fronts it with nginx; `CEZ_REMOTE=1`, `--bind-host`, ngrok guides, phone
   access. There is no remote-executor concept: no worker machines, no agent host registry, no
   dispatch to another box. The cloud offering is cezar run on a cloud box.
   → **Observed in the docs. This is the single largest correction to reason (b).**
3. **No credential proxy was found.** Provider/agent credentials live *on the same machine as the
   agents*:
   the agent CLIs keep their own logins (`~/.claude`, `~/.codex`; `CLAUDE_CONFIG_DIR`,
   `CODEX_HOME` are honoured), and cezar's own secret store is AES-256-GCM under `~/.cezar/secrets/`
   with a per-machine data key in the OS keychain (or a `0600` key file when there is no keychain —
   "a server, a container, an install that skipped optional packages", in its own words). Secrets are
   scoped project/workspace with audiences `checks` and/or `cezar`; **an agent step never receives a
   `checks` secret** (a `secrets:` key on an agent step is a load-time error). Agents get a
   least-privilege env, not your full environment; `CEZ_ENV_PASSTHROUGH` and the
   `CEZ_AGENT_ENV_FULL=1` escape hatch widen it. A per-session `CEZ_TRACKER_CAPABILITY` token lets
   `cez tracker` touch its own issue only, dies with the session, is stripped from inherited envs,
   and is redacted from transcripts (redaction is best-effort, on by default,
   `CEZ_REDACT_SECRETS`).
   → **Observed. Credential *custody* is real; credential *transport* is environment injection into a
   process that also has your agent logins and your home directory.**
4. **No container domain was found.** Nothing in the pinned docs (or the prior survey's read of the
   cockpit, API and workflow code) models a container: no attach, no
   list, no exec, no per-task image. A workflow `command` can of course run `docker compose …` —
   the docs' own examples do, for preview stacks — but that is a shell string, not a resource.
   → **Observed (documentation). Source confirmation is a research item (R1).**
5. **No built-in auth.** Verbatim: "**No built-in auth.** The cockpit binds `127.0.0.1` and trusts
   the machine" (`docs/reference.md`). The VPS install puts an authenticated nginx front in front of
   it ("put an **authenticated public front** in front of it"); with `--external-proxy` cezar supplies
   none. The task terminal is on for a local cockpit and off on a hosted one (`CEZ_REMOTE=1` or a
   non-loopback bind), and forcing `CEZ_TERMINAL=1` there, in its words, "hands a shell on the server
   to anyone your reverse proxy admits".
   → **Observed; the last sentence is the risk Vito's cockpit must answer in R5.**
6. **No herdr/tmux integration was found.** The task terminal is its own node-pty surface. Nothing in
   the pinned docs knows a pane, a multiplexer, or a remote terminal, and the prior survey's source
   read reports none. What it *does* know is how to spawn `pi`
   itself, as one of five `AgentRunner` backends (pi is marked experimental; persistent `--mode rpc`
   over JSONL, `provider/model` model selection, `--tools` allowlist mapping).
   → **Observed (documentation + prior source read). For us the interesting half is the pi backend,
   not the terminal.**
7. **One very large supervisor.** The stateful supervisor lives in a **10,059-line / 528 KB file**
   (`workflows/run.ts`). `dispatch/engine.ts`'s own header calls itself "the PURE half" and says the
   stateful half "lives in `RunManager` (`workflows/run.ts`), which owns the store, the queue and the
   timers" — and that file's children-in-flight ceiling is a contract constant
   (`DISPATCH_MAX_IN_FLIGHT`, re-exported rather than restated, nine lines after the header).
   → **Observed: the file size and the quote. Hypothesis (from the prior survey): that the stateful
   half is one unwieldy class. Decided for Vito: the consigliere is its own package from day one.**

---

## 4. Gaps, one by one

The requester asked four questions. Each is answered for cezar, then for our ground. Labelling
matters here: a documentation answer is weaker than a source answer, and both are weaker than a run.

### 4.1 Is the Cezar supervisor sandboxed?

**Cezar: no** (§3.2.1 — the supervisor is a host process).

**Vito: it cannot be otherwise — and that is a design tension, not an oversight.** Our supervisor
must reach the docker daemon, the git worktree, the proxy store and the AFK landing path; it is the
one host-side component that *must* be trusted. Cezar's answer (run it on the machine you trust) and
ours (run it on the Mac, keep every agent in colima) are compatible: Vito is host-side, the crews are
not. What this costs us, and cezar does not pay, is a spawn path that has to cross the container
seam every time — and that is exactly the seam we already own (§5).

**Open:** whether Vito's cockpit and orchestrator are one process or two. Two is the safer shape
(the cockpit must be able to die without stopping the queue), and it is the shape cezar's own
`run-index.ts` seam implies. One process is simpler to build first. This is a wayfinder question.

### 4.2 Are keys, tokens and other secrets secured in a credential proxy?

**Cezar: no** (§3.2.3 — its documented model is a machine-local store plus environment injection into the agent process).

**Vito: yes, and it is already built.** Provider keys live only in `~/.sandcastle-secrets/`
(0600, outside the repo); a per-run HAProxy sidecar holds them via `--env-file` and injects
`Authorization` upstream; the sandbox sees `http://llmproxy:<port>/v1` and a *keyless sentinel* in
`.sandcastle/models.json`; every other provider header is deleted, so a sandboxed client cannot
smuggle its own credential (`credential-proxy/README.md`; ADR-0020, ADR-0021, ADR-0024, ADR-0028).
The container env is a *name manifest*, not an inheritance: `planEnv` deletes before it fills
(ADR-0002, ADR-0022), and the key gate refuses a launch that would ship a valued provider key.

**What Vito must not do:** import cezar's model. The cockpit never holds a provider key; it holds
*one* credential — its own operator token. **Open:** whether even that rides the store's forward
allowlist (`forwards.mjs`'s `FORWARDABLE_NAMES`) rather than a config file. That is an unchecked
suggestion, not a security property, until the allowlist and its exposure rules are read (R5).

### 4.3 Can it attach to existing Docker containers, where our pi agents live?

**Cezar: none found** (no container domain in the pinned docs; R1 confirms).

**Vito: not natively either, and this is the sharpest technical gap.** Two facts from our own tree:

- The SDK that creates our sandboxes, `@ai-hero/sandcastle` 0.12.0, names each container
  `sandcastle-<uuid>` and exposes **no container identity** on the handle it returns
  (`node_modules/@ai-hero/sandcastle/dist/index.d.ts`: `Sandbox` carries `branch`, `worktreePath`,
  `run`, `interactive`, `exec`, `close` — nothing else). Today the only container↔run mapping we have
  is the one the image writes itself: `hostname > .sandcastle/sandbox-id` (`tui-run/src/tui.mts.tpl`),
  read back by the broker's removal watchdog and by `--attach` (`TUI_ATTACH=1` → `docker inspect` the
  id → `docker exec -it … tmux -L pi-work attach`).
- The broker already owns the *restore* semantics for exactly this: `buildResumeArgv` produces the
  `docker start` + `docker exec -it` + `pi --session <in-container path>` script, with an argv budget
  and a refusal path (`herdr/README.md`, `herdr-broker-resume.mjs`).

So Vito's "attach" is not a new capability to invent; it is a **mapping to own** — task → worktree →
branch → sandbox handle → container → session. **Hypothesis (H1):** Vito creates its own containers
through a thin wrapper (a `createBindMountSandboxProvider` of our own, or `createSandbox` plus a
label/name we choose) so the registry is written by the creator, never discovered by guessing.
Gate: R4 (sandcastle lifecycle read) and P1 (a spawn that records its own id).

### 4.4 Can it spawn herdr sessions — including Docker containers, tmux, pi sessions?

**Cezar: none found** — it spawns `pi` as a subprocess, which is one third of the question (§3.2.6).

**Vito: three different spawners are in play, and they are not interchangeable.**

| Spawner | What it can create | Where it runs | What we know |
|---|---|---|---|
| **herdr** | workspaces, tabs, panes, terminals, worktrees, agents; controls saved SSH machines (`herdr --machine <profile> …`) | host only — the CLI is not in the sandbox (`command -v herdr` fails inside the container; the pane env var `HERDR_ENV=1` is forwarded, the binary is not) | `Observed` from the installed herdr skill + this session's probe. Exact version/`--help` on the *host* is R3. |
| **sandcastle** | a worktree + a container per `createSandbox`; `exec` with per-line streaming | host, driving the docker CLI | `Observed` in `dist/index.d.ts`; container naming and `docker rm -f` on close observed in `dist/chunk-CP3TYXZA.js`. Crash-path cleanup is **not** verified — R4. |
| **docker + tmux (inside the container)** | the pi session (`tmux -L pi-work`), any shell | already there | `Observed` in `tui-run/src/tui.mts.tpl`. |

**Open (Vito's identity question):** is herdr a *surface* Vito reports into (like the broker does),
a *spawner* Vito drives, or both? The broker's contract says herdr owns pane state and the broker
owns reporting (ADR-0005); a Vito that also spawns panes becomes a second writer to that state.
**Hypothesis (H2):** Vito is a surface for run state and the spawner for *runs*; herdr stays the
spawner for *panes*, and the two meet in one report schema (P4).

### 4.5 Gaps the four questions did not name

- **Restart and orphan recovery.** Cezar reconciles on read: a crashed process's stale `running` row
  "reads as interrupted", and its run-index exists precisely so a dashboard read does not resume
  runs and spend tokens (prior survey §5.6). Ours has the same problem in three shapes: cockpit
  restart, orchestrator restart mid-task, and docker/colima restart. **Open: what is resumable?**
  pi sessions are files (`--session-id`, JSONL, tree-structured), so a pi run is resumable in
  principle; a container is not (sandcastle's `docker rm -f` on close, and no identity on the
  handle). This must be in the first slice's design, not added later.
- **One landing authority.** Our merges are not a `git merge` the cockpit can call: they are the
  AFK boundary — preflight, `--ff-only`, the four-gate reconcile merge, close-implies-merged, the
  merge-blocked bug with its repair budget (`afk-run/README.md`, ADR-0014). Vito's queue and the AFK
  loop both wanting to land the same run is a two-writer bug of the exact class the field designed
  away. **Open: does Vito delegate completion to the AFK loop, or own the boundary behind the
  existing single-flight lock (`afklock.mjs`)?**
- **Cost of parallelism.** Every run today starts its own proxy network + sidecar
  (`startProxyLifecycle`) and a 4 GiB container cap (`vmguard`). Ten parallel tasks = ten sidecars
  and ten networks on a laptop VM. **Open: bounded concurrency first; shared network only after
  measurement** (the cap and the isolation are per-run today, and both would change meaning).

---

## 5. What our ground already gives Vito (observed)

This is the part cezar cannot lend us, and the part the plan should stand on. **Provenance note:** this
session itself ran *inside* a sandbox container (Debian 12/aarch64, no `docker` CLI, no `herdr` on
`PATH`, `HERDR_ENV=1` forwarded), so every host-side claim here comes from the repo and the installed
skills, not from a host shell.

| Primitive | Fact | Source |
|---|---|---|
| **Spawn a worktree + sandbox** | `createSandbox({ branchStrategy: { type:'branch', branch }, sandbox: docker({ imageName, mounts, network }), cwd })` → handle with `exec(cmd, { onLine })` (streaming is a *contract*, not an option), `run()`, `interactive()`, `close()`, `worktreePath`, `branch` | `node_modules/@ai-hero/sandcastle` 0.12.0 |
| **Structured agent stream** | `pi --mode json` = strict JSONL: session header, then `agent_start`/`turn_*`/`message_*`/`tool_*`/`agent_settled`, with `usage` (input, output, cache read/write, `cost.{input,output,total}`) | pi docs `json.md`, `message-types.md` |
| **Long-lived control** | `pi --mode rpc`: commands + responses + the same session events; `prompt`, `get_state`, `bash`, session commands | pi docs `rpc.md`, `rpc-commands.md` |
| **Durable pi session state** | pi writes one JSONL session file per session into a directory; our interactive slice already points `PI_CODING_AGENT_SESSION_DIR` at the **bind-mounted** `.sandcastle/pi-sessions`, and the ladder reads session mtimes from the host. **This is conversation state, not orchestration state:** it does not record container identity, lifecycle status, attachability after a restart, orphan ownership, or landing state — those are Vito's to build (C1) and to prove (P6) | `tui-run/src/tui.mts.tpl`, `herdr-working.mjs`, `bin/lib/seamcontract.sh` |
| **Attach** | `docker exec -it` into the container's `tmux -L pi-work` session; the broker's `buildResumeArgv` is the contracted form of this | `tui-run/src/tui.mts.tpl`, `herdr/README.md` |
| **Pane truth** | the narrow broker: allowlist, per-run token, seq rewrite, held frames, degraded ladder, container-removal watchdog | `herdr/README.md` |
| **Keys** | per-run HAProxy sidecar; keyless sentinel; name-manifest env; key gate refuses a valued key | `credential-proxy/README.md` |
| **Landing** | preflight + ff-only + four-gate reconcile + close-implies-merged + merge-blocked bug with a two-attempt repair budget | `afk-run/README.md`, ADR-0014 |
| **Remote reach** | the interactive **image** bakes userspace `tailscaled` and the entrypoint joins the tailnet as an ephemeral node per run (`tailscale up --tun=userspace-networking`; the reusable ephemeral key rides the store's forwards as `TAILSCALE_AUTHKEY`, excluded from AFK). The AFK image ships none of this (ADR-0003, D5) | `bin/lib/tpl/Dockerfile.tpl`, `tui-run/src/tui.mts.tpl` |
| **The floor** | `npm run verify` (comment gate, gitleaks, actionlint, health ratchet, complexity, suite) is the local CI mirror; a landing states what ran and what skipped | ADR-0033, `AGENTS.md` |

**Consequence for the plan:** the existing primitives substantially reduce implementation risk *if*
the spawn path is `createSandbox` + `pi --mode json` and the event source is a file on the bind
mount. They do **not** establish run recovery: durable orchestration state (task identity, status,
attachability, orphan ownership, landing) is unbuilt and unproven, and stays an open gate through
S0 and P6. The hard parts for us are the ones cezar never had to solve: container identity, landing
authority, restart/orphan recovery, and a cockpit that is reachable from a phone without becoming a
shell on the Mac.

---

## 6. The plan

### 6.1 Further research (R — each with an acceptance artifact)

| # | Question | Method | Acceptance artifact |
|---|---|---|---|
| **R1** | Which cezar mechanisms are worth reimplementing, and with what schema? | Read source at `a0e3945`: `packages/contract/src` (zod schemas), `runs/run-index.ts`, `workflows/run.ts` (queue, `maxParallel`, watchdog, parent-park), `dispatch/engine.ts`, `core/agent-runner.ts` (pi backend), `packages/web` task view + mobile breakpoints | a note: per-mechanism **copy / avoid**, with the actual field names and the API routes read from the schemas |
| **R2** | What does a pi run actually emit, at what rate, with what usage fields? | one scratch run of `pi --mode json` against a throwaway repo; count events, bytes, tool-call volume; inspect `usage.cost` presence per provider; inspect the session JSONL size and growth | measured numbers (events/min, KiB/min, cost present or not per provider) — the input to the event store and the UI throttle |
| **R3** | What is herdr's real surface on the host? | `herdr status`/`--version`; the help text of each group (`agent`, `pane`, `terminal`, `worktree`, `machine`, `session`); one probe: create a pane, start a pi agent, `--wait`, capture output; one probe against a saved tailnet machine | a probe transcript + the decision input for H2 (surface vs spawner) |
| **R4** | What survives a sandcastle sandbox at each failure? | read `dist/` close/abort/cleanup paths; run P1 and then: kill it, Ctrl-C it, `docker restart` colima, delete the worktree | a fault matrix: what survives, what leaks, who owns cleanup; and whether container identity can be labelled |
| **R5** | Can a browser-reachable cockpit stay inside our trust posture? | threat note: bind exposure, tailnet ACL assumptions, operator token custody, origin/CSRF, per-stream authorization, PTY attach as remote code execution, transcript sensitivity, what the cockpit may read from the host fs | a threat note + one ADR-sized decision, before any browser PTY is built |
| **R6** | Who lands a run? | read `afklock.mjs` + `endOfRunSync` for a second caller; design a persisted run state machine with a lease and idempotent transitions | the two-supervisor race test plan (feeds P5) |

### 6.2 Prototypes (P — throwaway, each answers one question)

Ordered by the risk it retires, not by build order. P1 and P2 can be built in parallel.

| # | Prototype | Question it answers | Explicitly throwaway |
|---|---|---|---|
| **P1** | **spawn-one** — a script: create worktree+sandbox, `exec('pi --mode json …')`, write a run record (`id`, worktree, branch, container id, session file, status), print, close | Does the consigliere seam hold end to end, and what does it cost to build? | yes: no API, no UI |
| **P2** | **read-only index** — one page (phone-first) rendering a `runs.json` written by P1 and one run's event slice; reads only | Is the steward/consigliere boundary real when the UI is dumb? Is the phone layout honest? | yes: no mutations, no spawn |
| **P3a** | **structured streaming** — SSE from the event source; compare *session-file tail on the bind mount* vs *stdout JSONL through `exec.onLine`* | Which source is authoritative; ordering, reconnect, backpressure, duplicates? | yes |
| **P3b** | **interactive attach** — xterm.js PTY into the container's tmux session, behind the operator token, with origin checks | Does attach reuse `buildResumeArgv`/`docker exec -it` cleanly, and what does it open? | yes: behind R5 |
| **P4** | **herdr agreement** — report the same run into herdr (broker-shaped frames or `herdr agent` calls) and diff the two surfaces | Can one truth serve two surfaces without a second writer? | yes |
| **P5** | **queue + landing on a scratch clone** — two tasks, `maxParallel=1`, one attempt to land through the real AFK boundary | Does landing happen exactly once, and what does the refusal look like in the UI? | yes: scratch repo only |
| **P6** | **restart** — kill the cockpit, kill the orchestrator mid-task, restart colima; then reconcile | What is rediscovered, what is resumed, what is orphaned? | yes |

P3 is deliberately split: structured streaming is a *data* question, attach is a *security* question,
and building them together would hide which one failed.

### 6.3 Sequence to the first thin vertical slice

Bounded on purpose: **one or two concurrent tasks** until R2/R4 produce the measurements. Variants,
automations, trackers, workflows, cost dashboards, multi-machine, and delegations are **out of slice
one** and stay out until the slice is boring.

| Step | Build | Exit criterion |
|---|---|---|
| **S0** | the run record — one file per run, written by the creator, plus a raw append-only event capture (P1/P6 rules). **This step needs its own design gate first:** event persistence, sequencing, reconnect, and restart behaviour are unproven, and a raw log alone is not orchestration state | a run survives a cockpit restart and reads back |
| **S1** | spawn — one task = one worktree + one sandbox + one pi session, stopped by signal | a task starts, streams, ends, and leaves a reviewable diff |
| **S2** | steward — capabilities, not routes: list runs, read one run, start a run, stop a run, read its events, read its diff | a second client (curl) can do everything the first page does |
| **S3** | the table — list, detail with live stream, stop, diff; phone-first layout | start and review one task from a phone, on the tailnet |
| **S4** | attach and continue — PTY attach to the task's tmux session; continue a finished task via its pi session | resume works after a cockpit restart |
| **S5** | queue and landing — bounded concurrency, and one landing authority | two tasks, one queue, exactly one landing |
| **S6** | delegation — child tasks in their own worktrees, reports returning to the parent, hard child ceiling | a parent parks, four children at most, nothing auto-merges |

Only after S6: usage & cost (the data is already in the events), GitHub issues (a second UI over a
`gh` we already call host-side), automations.

### 6.4 Candidate changes to the existing codebase (hypotheses, each with a gate)

Nothing here is decided. Each row is contingent on the named evidence.

| # | Candidate change | Why it might be needed | Gate |
|---|---|---|---|
| **C1** | an owned container identity: a task↔sandbox↔container↔worktree↔session registry, written by whoever creates the container (a labeller or our own provider wrapper) | the SDK's handle carries no container id, and `sandcastle-<uuid>` is undiscoverable by design | R4 |
| **C2** | event source: the bind-mounted pi session JSONL as the primary stream, stdout JSONL as a cross-check | the session dir is already mounted and already read (freshness), so a second transport may be unnecessary | P3a |
| **C3** | attach via the broker's `buildResumeArgv` + `docker exec -it` + `tmux -L pi-work` | it is contracted and already exercised by restore and `--attach` | P3b, R5 |
| **C4** | keep one proxy lifecycle per run, bounded concurrency; no batch-shared network | `vmguard`'s 4 GiB cap and the network are per run; sharing changes isolation, quota attribution and cleanup | R2, R4 measurements |
| **C5** | cockpit on host loopback, reached over the host's tailnet; no per-container tailscale node for Vito | per-container ephemeral nodes are right for interactive sessions, wrong for one long-lived service | R5 |
| **C6** | landing authority: Vito delegates completion to the AFK boundary, or owns it behind the existing single-flight lock — never both, never a second reconciler | two writers to `afk/staging` is the incident class ADR-0014 exists to prevent | R6, P5 |
| **C7** | one report schema shared by the broker and Vito; herdr keeps pane truth, Vito reports runs | avoids two truths about the same agent | P4 |
| **C8** | branch/worktree naming so Vito tasks and the AFK `afk/staging` strand cannot collide | both use `.sandcastle/worktrees/` and the same repo | design note before S1 |

### 6.5 The wayfinder's questions

The pass this document hands over should answer, in this order:

1. **One process or two** for cockpit + orchestrator (§4.1).
2. **Does Vito own the queue, or does it drive the AFK loop?** — the answer decides C6 and most of S5.
3. **Is herdr a surface or a spawner** for Vito (H2)? — decides P4 and whether Vito needs its own
   pane story at all.
4. **What is the event source of record** (H, C2) — decides the steward's schema.
5. **What may a browser do?** — decisions for R5 before S3 ships anything reachable.
6. **What is the maximum concurrency for slice one**, and what does the laptop do at that number?

---

## 7. Sources and freshness

- **Cezar**, `open-mercato/cezar` @ `a0e39453bce53fd800ece924e7898d269be69bbe` (2026-11-07): `README.md`, `docs/reference.md`, `docs/server-install/ubuntu-vps.md`, `docs/issue-trackers.md`; metadata via `gh api repos/open-mercato/cezar`. Counts and screenshots age in days.
- **Prior survey**: `docs/research/vito-prior-art.md` (2026-11-07) — the source-level read of Cezar's `RunManager`, `dispatch/engine.ts` and `runs/run-index.ts`, and the field-wide patterns this document borrows its vocabulary from.
- **Our tree**: `docs/architecture/domain-map.md`, `herdr/README.md`, `credential-proxy/README.md`, `afk-run/README.md`, `docs/architecture/gates.md`, `bin/lib/tpl/Dockerfile.tpl`, `tui-run/src/tui.mts.tpl`, `.sandcastle/main.mts`, ADRs 0002, 0005, 0012, 0014, 0020–0025, 0033.
- **Dependencies as installed**: `@ai-hero/sandcastle` 0.12.0 (`dist/index.d.ts`, `dist/sandboxes/docker.js`, `dist/chunk-CP3TYXZA.js`); pi coding agent docs `json.md`, `rpc.md`, `message-types.md`, `session-format.md`.
- **Not verified this session, and marked as such**: cezar's UI quality and phone behaviour (no execution); cezar's source tree beyond the line count (R1); sandcastle's crash-path cleanup and any container labelling it may support (R4); herdr's host CLI version and machine forwarding (R3); whether a browser cockpit can be exposed safely (R5).
