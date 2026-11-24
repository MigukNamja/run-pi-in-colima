# vito/back-end

The Vito steward: a loopback-only HTTP service that starts Vito runs and lets a
browser watch them. It is the only writer of *process* state (which child it
spawned, which child it killed); it never authors run state — `record.json` and
`events.ndjson` stay orchestrator-authored, and the steward only reads and
projects them.

## What crosses the seam

- In: one `task` string per accepted run; HTTP requests from the cockpit (vite proxies
  `/api` to this listener) or a local client.
- Out: JSON projections of orchestrator run records; an SSE stream of an
  orchestrator event log; a spawned `node vito/orchestrator/spawn-one.mjs`
  child per run (one at a time).
- Config: `VITO_STEWARD_PORT` (default 4400), repo root resolved from this
  folder's position, runs dir `vito/orchestrator/.runs`.

## Interface

All API paths are prefixed `/api/vito`. This is the steward's **internal** API —
the route table over its own supervisor, run projections and event tail; the
`/api/v1` cockpit surface below is an adapter served by the same listener over
the same internals. It is not vestigial: do not delete it as one.

No page is served at `/`: any non-API path is a 404 JSON error, and the root's
message names the cockpit at `http://127.0.0.1:5173/`.

| Route | Method | Behaviour |
| --- | --- | --- |
| `/api/vito/health` | GET | `{ok, runsDir, steward:{pid, since}, activeRunId}` |
| `/api/vito/token` | GET | `{token}` — the per-boot secret every POST/PATCH/DELETE must send as `x-vito-token`, else 403; the cockpit reads it same-origin at load |
| `/api/vito/runs` | GET | Projected rows for every `.runs` record, newest first (`title` = first task line capped at 80 chars, `controllable` = this steward owns the live child) |
| `/api/vito/runs` | POST | Body `{"task": "...", "model": "...?", "base": "...?", "attachments": ["path", ...]?}` → `202 {id}`; 400 on a wrong-shaped body; 409 if a child is live; 503 when the orchestrator refuses (missing `node`, missing `.sandcastle/models.json`, spawn failure) |
| `/api/vito/runs/:id` | GET | Row plus `container`, `proxy`, `sessionId`, `eventCount`, `lastSeq`; 404 when the record is absent (falling back to a stashed spawn-failure message when the child died before writing a record) |
| `/api/vito/runs/:id/cancel` | POST | SIGTERM the child's process group, SIGKILL after 10 s → `202`; 409 for a foreign/already-cancelled run; 404 for an unknown id |
| `/api/vito/runs/:id/events` | GET | SSE: replay of the last complete ≤2000 events (`id:` = seq), then tail-poll at 400 ms with `: ping` heartbeats; ends with an `event: status` frame when the record reaches a terminal status; honours `Last-Event-ID` header or `?lastEventId=` |

## Host-only gate

When started as a process (`node vito/back-end/src/server.mjs`) the steward requires a `x-vito-host-token` header on every request — each route, SSE, the `/api/vito/token` endpoint and the WebSocket upgrade — else `401`. The token is a fresh 32-byte value per boot, written 0600 to `tmp/vito-steward-host-token` (or `VITO_STEWARD_HOST_TOKEN_FILE`; the token itself never travels in an environment variable). It must stay outside any path mounted into a step container; the vite proxy reads that file and stamps each proxied request, so the browser never holds it and a container (which reaches the loopback listener through the VM gateway) cannot obtain it. An agent-gateway token is refused on every route (`test/host-gate.test.mjs`). `createSteward()` in tests leaves the gate off unless `hostToken` is passed.

## Sandboxed step runner

`src/runner/runner-*.mjs` runs one Vito step agent as `pi --mode rpc` over piped stdio in a locked-down container (#1045):

- **Network**: `startStepRunner` starts the credential-proxy sidecar on an `--internal` per-run network with a `gateway` listener (`llmproxy:4410` → the run's loopback agent gateway, path-allowlisted to the gateway routes, source-pinned to the subnet). The steward listener is not requested, so no steward route is reachable. `vmguard` keeps capping the container because it sits on that run network.
- **Container**: host uid/gid, `--cap-drop ALL`, `no-new-privileges`, read-only root, tmpfs `/tmp` and `$HOME`, pid and memory caps. pi starts with `--no-extensions --no-skills --no-prompt-templates --no-themes --no-mcp`. Env allowlist: the gateway URL and the per-run token; no provider key or forwarded credential.
- **Mounts**: the clone (`/work`) and session dir (`/sess`) writable, `models.json` read-only at `/opt/vito/models.json` (the wrapper copies it into the tmpfs home, because a bind mount nested in the tmpfs home leaves root-owned parent dirs that pi cannot write its trust lock into). Every mount is `realpath`-checked in both directions against the steward host-token file and refused if it covers or sits inside it. The session dir is created by the host (host-uid owned) and refused under `.sandcastle/pi-sessions`, so host take-over resume cannot find the run.
- **Checks**: `runChecks` runs `npm test` and `npm run gate` each in a fresh `git clone --local --no-hardlinks --template=` and a `--network none` container, removing the clone afterwards. `runChecks` takes the run's base commit and, after checking out the agent's branch, replaces `package.json`, `package-lock.json`, `scripts/`, `.github/`, `.githooks/`, `.gitleaks.toml`, `bin/`, `comment-gate/`, `guards/` and `scanners/` with the base commit's, so the commands and the gate and test sources that judge the agent are not the agent's to edit. Still taken from the agent's tree: the code under test (everything outside those paths, including the suites it owns under `vito/`, `test/` and `payload/`); `node_modules` can be mounted read-only. `runSandboxed` calls it once, after a run exits 0 uncancelled, with the base commit it resolved and held in memory before the agent started (never read from the clone), and records the results as `checks` on the run record.
- **Hand-back**: the container entrypoint is `src/step-wrap.sh` (mounted read-only at `/opt/vito/step-wrap.sh`), which runs pi, forwards SIGTERM to it and writes `/sess/handback.bundle` (`git bundle --all` of `/work`) once pi has exited. `docker kill` leaves no bundle; the host fetch (`vito/orchestrator/src/handback.mjs`) recovers the commits from the clone either way, so the bundle is only an optimisation.
- **Chat and resume** (#1046): `startStepRunner` returns `chat` (`attachRpcChat`: JSONL on the child's stdio, `steer(message)` sends a `prompt` with `streamingBehavior: "steer"`, `state.settled` flips on `agent_settled`); with `steerFile` it tails the run's `steer.ndjson` and forwards each new line until the child exits. `resume: true` adds `--continue`, so the same session dir and `/work` clone continue the earlier history. A real-model turn through docker is not exercised by the suite.
- **Production start** (#1053): the steward's `Supervisor` starts every queued run through `createStepLauncher` (`src/supervisor-step.mjs`) unless `spawnOnePath` is given or `VITO_STEP_RUNNER=off`. It clones the repo into `<run>/clone` on branch `vito/<id>`, uses `<run>/session` and `<run>/steer.ndjson`, sends the task as the first `prompt`, scopes the gateway token to `request.issue` (`POST /api/vito/runs` accepts an optional integer `issue`; intake sends it), and on exit fetches the branch into `<run>/repo.git` before settling the record (`done`, `failed` or `cancelled`). `task-retry` passes `resumeOf`, so the retry reuses the failed run's clone and session dir with `resume: true` and sends no new task prompt. A steward restart still marks live runs interrupted and removes their containers. Image: `VITO_STEP_IMAGE`.
- **Teardown**: container exit, `stop` or a refused start removes the container, the proxy sidecar and network, and revokes the token.

## Prompt box surface

Durable prompt-box state for a run, stored under `<run>/promptbox/` and served at the same internal API prefix (`src/promptbox.mjs`):

| Route | Method | Behaviour |
| --- | --- | --- |
| `/api/vito/runs/:id/promptbox` | GET | `{items, memory, updatedAt?}` — the prompt box's durable chat messages, action cards, question cards and memory; 404 for an unknown run |
| `/api/vito/runs/:id/promptbox/messages` | GET, POST | POST `{kind: chat\|action\|question, body, idempotencyKey?}` → `201` item, or `200` with the original item when the key was already used (appended once); 400 on a wrong shape |
| `/api/vito/runs/:id/promptbox/memory` | GET, PUT | PUT `{memory: string}` replaces the run's memory |
| `/api/vito/runs/:id/promptbox/review` | GET | the review packet of a finished run: `{summary, diff: {branch, stat, patch}, gates, assumptions, decisions}` (`gates`/`assumptions` come from the run record; 409 while the run is not finished) |
| `/api/vito/managers/:id/tasks` | POST | manager token or browser token. `{task, model?, base?}` starts a run → `202 {id}`; when an in-flight run's task names the same paths, `{id, warnings:[{runId, paths, message}]}` — a warning never blocks the spawn |
| `/api/vito/managers/:id/task-message` | POST | `{taskId, message}` appends a steer line to the live run's `steer.ndjson` → `202`; 409 when the run is not live, 404 when unknown |
| `/api/vito/managers/:id/task-cancel` | POST | `{taskId}` cancels a run → `202` |
| `/api/vito/managers/:id/task-retry` | POST | `{taskId}` re-enqueues a failed or cancelled run's task → `202 {id, retryOf}`; 409 otherwise |
| `/api/vito/managers/:id/actions` | POST | `{body, idempotencyKey?}` records an action card in the manager run's prompt box |
| `/api/vito/managers/:id/say` | POST | `{text, idempotencyKey?}` posts an assistant chat message in the manager's prompt box |
| `/api/vito/managers/:id/clarify` | POST | `{questions:[{question, default}]}` (1–5) posts one batch of `question` cards, each carrying its recommended default; 409 while an earlier batch has no user reply, so a vague message gets one round only |
| `/api/vito/managers/:id/propose-landing` | POST | `{taskId, reason?, idempotencyKey?}` records a pending `land-run` action card for a finished run (409 otherwise); it never lands anything — only the browser-token `decision` does |
| `/api/vito/managers/:id/decision` | POST | browser token only — the `x-vito-manager-token` header is refused with 403; body `{action: "land-run", taskId, reviewedSha}` re-checks that the run's branch is still at `reviewedSha` (409 if moved), merges it with current main in a `tmp/land-<id>` worktree, runs the gate (`npm run gate`; 422 on refusal), serialises landings and fast-forwards main → `200 {id, landed, previous}`; main is untouched on any refusal. Never a manager tool. Also `{action: "accept"\|"revise"\|"discard", taskId, feedback?}` decides a finished run's review packet: accept records the decision (it lands nothing), revise appends `feedback` to the same run's steer log and sets it running on the same branch (400 without feedback), discard removes the branch and worktree. Also `{action: "undo-land", taskId}` → `200 {id, branch: "undo/<id>", base, head}`: prepares a revert branch off main from the run's recorded `landing.json` (`-m 1` for a merge landing); 409 when there is no landing, the branch exists, or the revert conflicts; main is never touched |
| `/api/vito/project/settings` | GET, PUT | browser token only. PUT `{autoLand: boolean}`; `autoLand` defaults to `false`. When true, a run that exits in `review`/`done` with a branch lands unattended through the same gated path as `land-run` and records `landing.json` `{landed, previous, auto}` plus a `landed-unattended` card (carrying the Undo action) in the run's prompt box; a red gate, conflict or moved main posts a `needs-you` card and leaves main untouched |

The manager token (`steward.managerToken`, header `x-vito-manager-token`) is separate from the browser token and is accepted only on the manager routes above, never on `decision` or any other mutation; Host and Origin checks apply to every route.

## Cockpit surface (`/api/v1`)

The same listener also answers the vendored cockpit's `/api/v1` shape
(`src/cockpit.mjs`), so the React cockpit can run against the real steward:

| Route | Method | Behaviour |
| --- | --- | --- |
| `/api/v1/health`, `/api/v1/config`, `/api/v1/providers`, `/api/v1/models` | GET | Live answers: process/runner health, an honest minimal config (`defaultRunner: "pi"`, one run at a time), provider status (pi connected only when the host's `.sandcastle/models.json` exists), and pi's host model catalog. |
| `/api/v1/p/:projectId/runs` | POST | Start a run: body `{task, model?, baseBranch?, images?, workflow?}` per the cockpit contract → `201 {id, warnings?}`. Unwired-but-harmless keys (variants, scheduling, toggles) start the run without them and say so in `warnings`; unwired-and-refusing ones (runner ≠ `pi`, workflow, steps, multiple variants, dispatch, readOnly, staged upload ids) are a 400 that creates nothing. Inline base64 attachments (≤20, ≤28 MB total) are decoded to a staging dir and passed to the child; 409 maps a live run, 503 a failed orchestrator preflight. |
| `/api/v1/runs/:id` | GET | Projection of the run's `record.json` (status, task, model, branch, worktree, container, timestamps, attachment names, error when failed); 404 for an unknown id. |
| `/api/v1/runs/:id/events`, `/api/v1/ws`, telemetry `POST`s | mixed | SSE tail of the run's event log, the cockpit's WebSocket upgrade, and 204-drop telemetry. |

| `/api/v1/workspace/managers`, `…/managers/:id/messages`, `…/actions/:actionId/decision`, `…/memory[/:key]` | GET, POST, PUT, DELETE | The Manager screens' routes (`cockpit-managers.mjs`). A manager is any run that has a prompt box; its items project to the cockpit's message shapes. `decision` marks a card `done`/`rejected`/`dismissed` once (409 after). Memory entries are capped at 40 entries / 6144 bytes. |
| `/api/v1/workspace/questions[/:key/answer\|dismiss]`, `/api/v1/workspace/attention` | GET, POST | Open and closed question cards and the Needs-you list, derived from the managers' prompt boxes. |
| `/api/v1/workspace/events` | GET | SSE with `manager-change` and `manager-message` frames when a prompt-box item is written. All of these answer `409` when `VITO_MANAGERS=off`. |

Everything else under `/api/v1` answers from the captured fixtures
(`COCKPIT_FIXTURE_ALLOWLIST`); an unmatched request is a 404/501 plus a line in
the unmatched log.

## Invariants

- Binds `127.0.0.1` only. A request whose `Host` is not `127.0.0.1[:port]` /
  `localhost[:port]` gets 403; a `POST` whose `Origin` is present and not one
  of those two forms gets 403. No CORS headers are ever sent.
- Concurrency 1: at most one live spawned child; `POST /runs` while one is
  live is 409.
- Cancel only steward-owned children (the child it spawned and still tracks);
  a run started by the CLI or by a previous steward process is never signalled.
- Corrupt or incomplete run records fail the request loudly (500, path in the
  message); missing records are plain 404s.
- Graceful shutdown (SIGTERM/SIGINT) ends SSE streams, terminates the live
  child (TERM, then KILL after 5 s), closes the listener and exits 0 — no
  timer or socket keeps the process alive.

## Error modes

- `403` foreign Host/Origin; `404` unknown run or path; `405` wrong method;
  `409` run already live / cancel not owned / cancel repeated;
  `413` oversized body; `500` corrupt run record or unexpected failure;
  `503` orchestrator unavailable (refusal message passed through verbatim).
- A child that dies before writing a record has its stderr tail (4000 chars)
  stashed and surfaced as the 404 body once; the entry is dropped when its
  record appears.

## Index

- `src/server.mjs` — listener, routing, request guards, SSE wiring, CLI entry.
- `src/supervisor.mjs` — child lifecycle, cancel, failure stash.
- `src/supervisor-budget.mjs` — the per-run wall-clock budget (default 60 min, `VITO_RUN_BUDGET_MINUTES`); a `waiting` run accrues none; an overrun is cancelled and posts a needs-you card with the log tail.
- `src/quietwatch.mjs` — the quiet watch: a run with no log output for 2 h raises one needs-you card per quiet spell; the next output dismisses it.
- `src/runs.mjs` — reads and projects orchestrator run records.
- `src/managers.mjs` — the manager action routes and their scoped token.
- `src/promptbox.mjs`, `src/promptbox-store.mjs` — prompt box routes and their store under `<run>/promptbox/` (`items.ndjson`, `memory.json`, `files/`); never touches `record.json` or `events.ndjson`.
- `src/events.mjs` — event-log replay/tail helpers, SSE frame encoding.
- `test/` — node:test suites; run from the repo root with `npm test`.

## Manager turn

- `src/manager-turn.mjs` — `createManagerTurns` gives the production steward a per-manager runner whose default agent answers a posted chat message with a `say` reply; one manager turn at a time, with one retry that replays a journal of executed tool calls instead of re-running them, and a usage-limit turn (`error.usageLimit`, `error.resetAt`) parked with a needs-you notice and resumed once after the reset; a turn stuck for 30 minutes is aborted and a notice is posted.
- `src/attention-gate.mjs` — the attention gate: polls every 60 s (issues via an injected ETag-conditional fetch) and wakes the manager only for a new item — a run entering blocked, failed, review or waiting, a new question, a run idle 2 hours, a new or relabelled open issue — each reported once, batched into one turn, at most one gate turn per 5 minutes.
- `src/manager-tools.mjs`, `src/manager-mcp.mjs` — the stdio MCP forwarder: each tool call (`spawn`, `message`, `say`, `cancel`, `retry`, `propose-landing`, `clarify`, `action`) becomes an HTTP POST to the manager routes with the manager token; no tool reaches `decision`.
- `src/turnprompt.mjs` — the turn prompt: ticket and message text is fenced as untrusted data with a nonce absent from the text; a message over 2000 characters is written verbatim to the prompt box `files/` and referenced by path.
- `src/manager-mock-agent.mjs` — the dry-run agent with scripted tool calls, chosen by `dryRun` or `VITO_MANAGER_DRY_RUN=1`, so tests never run real pi.

## Agent gateway

The agent gateway: a second, narrow loopback listener a sandboxed Vito step agent dials. The GitHub token and the main Cezar API stay on the host; the container holds only a per-run token for this listener. Design: #1042, after the herdr broker pattern (`docs/architecture/herdr-broker-token.md`).

### What crosses the seam

- In: HTTP requests from one run's container, each with `Authorization: Bearer <run token>`.
- In: host-supplied `handlers` (`report`, `dispatch`, `readIssue`, `labels`); the gateway holds no GitHub credential itself.
- Out: the handler's JSON result, or a refusal.
- Out: one `audit` record per request (result, status, run id, method, path). The token is never in it.

### Interface

`startGateway({ handlers, audit?, labels?, maxBodyBytes?, maxConnections? })` resolves to `{ port, issue, revoke, stop }`, or `undefined` when the bind fails (fail closed). It binds `127.0.0.1` on an ephemeral port.

- `issue({ runId, issue })` returns a fresh 32-byte hex token bound to that run and its one ticket.
- `revoke(runId)` ends the token; `stop()` closes the listener.

| Route | Method | Behaviour |
| --- | --- | --- |
| `/v1/report` | POST | `handlers.report`, 202 |
| `/v1/dispatch` | POST | `handlers.dispatch`, 202 |
| `/v1/issues/:n` | GET | `handlers.readIssue`; only the run's own ticket, else 403 |
| `/v1/issues/:n/labels` | PUT | body `{add?, remove?}`; every label must be in the allowlist (`DEFAULT_LABELS`) or the whole change is refused 403 |

### Invariants

- Any other path is 404 and any other method on a known path is 405; neither reaches a handler.
- A missing, malformed, unknown or revoked token is 401, compared in constant time.
- Bodies over `maxBodyBytes` are 413, invalid JSON 400; a throwing handler is 502 with no message leaked.
- This listener does not make the main Cezar API safe: a container reaches any host loopback listener, so the main API needs its own host-only token (open question on #1042).

## Outbound traffic

The steward opens no outbound connection, and it carries no `codex-usage-probe` or
`provider-auth` module: those exist only in the upstream Cezar back-end, which is not
vendored here, and the front-end `provider-auth-alert` only classifies an error shape.
`test/no-unproxied-egress.test.mjs` pins all three. When the Cezar back-end is forked in,
each of those modules must stay deleted or run behind the llmproxy before this test is relaxed.
