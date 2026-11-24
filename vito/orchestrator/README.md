# orchestrator

The consigliere (map service 7): the only part of Vito that makes the factory move. P1 is
**spawn-one** — one task = one worktree + one sandbox + one `pi --mode json` session, with the
container identity owned by the creator (STORY §4.3, H1: the registry is written by whoever
creates the container, never discovered by guessing). This slice is a CLI prototype; queue,
concurrency, landing and restart/reconcile (S0/P6) are deliberately not here.

## What crosses the seam

- **one run directory** — `vito/orchestrator/.runs/<runId>/` (machine-local, gitignored):
  `record.json` (the run record), `events.ndjson` (the append-only event capture),
  `session.jsonl` (copy of the pi session file, when pi produced one), and `attachments/` —
  the staged copies of files passed with `--attachment`, mounted read-only into the sandbox at
  `/home/agent/attachments`. Attachment staging is copied bytes as regular files (never
  symlinks or archives); a run's `attachments/` lives exactly as long as the rest of the run
  directory — nothing is deleted at run end, so the evidence outlives the sandbox, and the
  teardown that removes the sandbox's worktree/container does **not** touch the run directory.
  Retention is the operator's call: delete the run directory (or prune old runs under `.runs/`)
  when its evidence is no longer needed — the attachment copies go with it, and the original
  files the operator staged from are never touched.
- **container identity** — the creator's choice, stamped onto `docker run`: the deterministic
  name `vito-<runId>` (for humans and `docker` commands) and the labels `vito.run-id=<runId>`
  (the identity of record, queryable: `docker ps -a --filter label=vito.run-id=<runId>`),
  `vito.task`, `vito.created-at`. A stale container holding the deterministic name is refused,
  never reused; the label, not the name, says who a container belongs to.
- **the branch** — `vito/<runId>`, created by the spawn and checked out into the worktree
  sandcastle makes. It forks from the run's **base**: `--base <branch>` names it explicitly,
  otherwise the base is the spawn's checked-out branch (its resolved commit sha is kept on the
  record as `baseCommit`). A second spawn claiming an already-recorded branch refuses instead
  of clobbering; a run branch that already exists in the repo refuses too; a base that does
  not resolve refuses before any record or container exists; two runs may share a base — the
  base is read, never claimed.

## Interface

`spawn-one.mjs` is the CLI entry; the three `src/` modules carry the contracts:

- `src/run-record.mjs` — the run record: vocabulary (`queued|running|waiting|review|done|failed|cancelled`),
  the legal-transition table (queued→running/cancelled; running/waiting/review→everything
  terminal; terminal states are final; `startedAt` set on running, `closedAt` on first terminal),
  `createRunRecord` (creator-stamped container identity inside the record, plus the run's base
  fields `baseBranch`/`baseCommit` and the attachment manifest `[{name, bytes, mediaType?}]` —
  metadata only, never the bytes), the atomic write
  (`.tmp` + rename, no torn reads, no tmp residue), and `claimBranch` (the refuse-don't-clobber
  check, which also refuses a branch name that already exists in the repo). `makeRunId`
  produces `<UTC stamp>-<hex4>` — docker-name-safe, time-sortable.
- `src/attachments.mjs` — the attachment staging seam (#519): `stageAttachments(runsDir, runId,
  sources)` copies each source into `.runs/<runId>/attachments/` under a basename-only safe
  name (`..` and separators stripped, collisions suffixed `-2`, `-3`, … — never overwritten,
  spaces and unicode preserved), refuses a missing, unreadable, directory or oversized source
  **before the run directory exists** (so a refused source leaves nothing behind) and enforces
  the per-file, total-bytes and count limits. `attachmentMounts(dir)` returns the single
  read-only mount `dir → /home/agent/attachments` (the sandbox path constant
  `ATTACHMENTS_SANDBOX_PATH` is the same one the task preamble names), and
  `attachmentsPreamble(attachments)` renders the task preamble listing the in-sandbox paths
  (empty string when there are no attachments, so the task text reaches pi untouched).
- `src/events.mjs` — the event log: one JSON object per line, `{"seq":<n>,"line":"<raw pi JSONL>"}`.
  `seq` is monotonic from 1 and survives a reopen (a torn final line — a crash mid-write — is
  truncated at the last complete line on open, so the sequence can never fork). A corrupt
  *complete* line fails loud; a torn *final* line is ignored on read.
- `src/provider.mjs` — the seam that owns container identity: `vitoDocker({ runId, … })` returns
  `{ provider, containerName, labels, stop }` where `provider` is a
  `createBindMountSandboxProvider` whose `create` runs the docker duties the vendored SDK does
  unexported (tilde/relative path resolution, file-mount parent creation as root, uid/gid
  defaulting to the host user, SELinux `z`, image-uid pre-flight, shutdown-registry
  `docker rm -f`) plus what the SDK does not allow: creator-chosen `--name` and `--label`s.
  The label-first identity is queryable without the run directory; the name is deterministic
  per run. `stop` is the keep-container-on-success path (`spawn-one` without `--close`).
- `src/proxy.mjs` — the credential-proxy sidecar seam: `startCredProxy()` reuses
  `.sandcastle/proxylifecycle/proxylifecycle.mjs` (never reimplements it — injectable docker runner is what
  makes it testable without a daemon) and `planEnv`/`loadForwards` from
  `.sandcastle/forwards.mjs`, returning `{ runId, network, container, env, teardown }`. The
  store (`~/.sandcastle-secrets`, override `RPI_PROXY_STORE_DIR`) alone holds the provider
  keys; the forwards manifest (`GH_TOKEN`, `TAILSCALE_AUTHKEY`, `OBSIDIAN_API_KEY`) is what
  crosses into the sandbox env — never the ambient environment, never `provider-keys.env`.
  `proxySummaryOf(handle)` is the `{ runId, network, container }` triple the run record carries.
- `spawn-one.mjs` — the orchestration: parse args → **start the credential proxy** (unless
  `--no-proxy`; a missing or invalid store refuses here with `ProxyConfigError`, before any
  record, container or network exists — the CLI prints the reason and exits non-zero) → resolve
  the base (`--base <branch>`, else the checked-out branch, via `git rev-parse --verify`; an
  unresolvable base refuses before any record or container exists) → claim
  branch → stage attachments (a refusal — missing source, over-size, count — also lands before
  any record exists) → write `record.json` (queued) → running (with `proxy` = `{ runId, network, container }`
  once the sidecar is up; it stays `null` only under `--no-proxy`, so the record distinguishes a
  store failure from a container-level DNS failure) → create provider + sandbox (real worktree
  under `.sandcastle/worktrees/vito-<runId>` forked from the base commit, on the proxy's per-run
  network — `llmproxy`
  resolves; models.json mounted read-only keeps the keyless sentinel; with attachments, the run
  folder's `attachments/` is mounted read-only at `/home/agent/attachments`) → `pi -p --mode json
  --model <ref>` with the task on stdin — preceded by the attachment preamble naming the
  in-sandbox paths when attachments exist — and `onLine` appending every raw line to
  `events.ndjson` (session id extracted from the `{"type":"session","id":…}` line) → copy the
  newest session file → done/failed by pi's exit code → with `--close` close the sandbox
  (dirty worktree preserved, clean removed) and keep the record, else stop the container and
  keep both. The proxy teardown is owned by the spawn: it runs in a `finally` on every exit
  path (success, agent failure, SIGINT via the lifecycle's own handlers) — a leak would be a
  network plus a `haproxy:3.4-alpine` container per spawn. Every record write is atomic; the
  record on disk when the agent starts already carries status running + the worktree + container
  name + proxy summary. Failure anywhere lands the record in `failed` with the reason before
  exit.

- `src/handback.mjs` — host side of the hand-back: `createRunClone` (`git clone --local --no-hardlinks --template=<empty>`) and `fetchRunBranch` (`file://`, hooks off, `transfer.fsckObjects`, `--no-tags`, into a bare target such as a `.ai/cezar/worktrees` copy). The host fetch is the primary path after `docker stop` or `docker kill`; `src/spawn-handback.mjs` runs it after every spawn (before sandbox close), fetching the run branch from the worktree into `<runsDir>/<runId>/handback.git`; a failed fetch is reported, never fatal. The spawn still uses a sandcastle worktree, not the per-run clone.

Tests: `vito/orchestrator/test/*.test.mjs` (node:test, zero new deps), wired into the root `npm test` glob. The
orchestration suite drives the real `createSandbox` through its official `_test` seam
(`buildSandbox` + `bindMountHandle`) against a temp git repo — the fake handle is the only mock.
The proxy suite (`test/proxy.test.mjs`) drives `startProxyLifecycle` with a fake docker runner
and `provider.create` with a recording one, asserting the launch argv: `--network` from the
handle, forwards cross, provider-key values and `DOCKER_HOST` never do.

## Running it (host with docker)

```
node vito/orchestrator/spawn-one.mjs "do the thing"            # container kept, worktree kept
node vito/orchestrator/spawn-one.mjs "do the thing" --close    # sandbox closed after the run
node vito/orchestrator/spawn-one.mjs "task" --model greenpt/glm-5.3-flash:medium --no-proxy
node vito/orchestrator/spawn-one.mjs "task" --base main        # fork the run branch from main
node vito/orchestrator/spawn-one.mjs "task" --attachment "./screenshot 1.png" --attachment ./spec.md
```

Success signal: the run directory printed first (`record:`/`events:` lines), then the final
record JSON on stdout with status `done` or `failed`; `docker ps -a
--filter label=vito.run-id=<runId>` shows exactly one container while it runs (and after, unless
`--close`), and `docker ps --filter label=runpi.credproxy` exactly one sidecar while the proxy
is up (none after — teardown owns every exit path). The agent's model traffic rides the sidecar
(`llmproxy` network alias). `VITO_MODEL` / `VITO_IMAGE` override the defaults;
`RPI_PROXY_STORE_DIR` overrides the store. `--no-proxy` skips the store entirely (bare env, no
network, `record.proxy` null).

## Intake producer

`intake.mjs` (`node vito/orchestrator/intake.mjs [--once]`) is the external producer that turns
`ready-for-agent` tickets into Vito runs by calling the steward's start-run API
(`POST /api/vito/runs`, sending the host token read from `tmp/vito-steward-host-token` and the
per-boot `x-vito-token`). It ports the `afk.sh` queue rules: ascending ticket number, umbrellas
never picked, a ticket with an open blocker or an unlanded `afk/parked/<n>` ref skipped (as is
anything blocked by a parked ticket), a ticket started once per producer process. At most
`VITO_INTAKE_MAX_PARALLEL` (default 3) runs are queued or running; `waiting` and `review` runs
release their slot. `VITO_STEWARD_URL` (default `http://127.0.0.1:4400`) and
`VITO_INTAKE_INTERVAL_MS` (default 30000) tune it. `afk.sh` and `tui.sh` are untouched.
