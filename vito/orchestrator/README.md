# orchestrator

The consigliere (map service 7): the only part of Vito that makes the factory move. P1 is
**spawn-one** — one task = one worktree + one sandbox + one `pi --mode json` session, with the
container identity owned by the creator (STORY §4.3, H1: the registry is written by whoever
creates the container, never discovered by guessing). This slice is a CLI prototype; queue,
concurrency, landing and restart/reconcile (S0/P6) are deliberately not here.

## What crosses the seam

- **one run directory** — `vito/orchestrator/.runs/<runId>/` (machine-local, gitignored):
  `record.json` (the run record), `events.ndjson` (the append-only event capture),
  `session.jsonl` (copy of the pi session file, when pi produced one). The record is the
  orchestration state; the event log is raw evidence; the session copy is conversation state.
- **container identity** — the creator's choice, stamped onto `docker run`: the deterministic
  name `vito-<runId>` (for humans and `docker` commands) and the labels `vito.run-id=<runId>`
  (the identity of record, queryable: `docker ps -a --filter label=vito.run-id=<runId>`),
  `vito.task`, `vito.created-at`. A stale container holding the deterministic name is refused,
  never reused; the label, not the name, says who a container belongs to.
- **the branch** — `vito/<runId>`, created by the spawn against the repo HEAD, checked out into
  the worktree sandcastle makes. A second spawn claiming an already-recorded branch refuses
  instead of clobbering.

## Interface

`spawn-one.mjs` is the CLI entry; the three `src/` modules carry the contracts:

- `src/run-record.mjs` — the run record: vocabulary (`queued|running|waiting|review|done|failed|cancelled`),
  the legal-transition table (queued→running/cancelled; running/waiting/review→everything
  terminal; terminal states are final; `startedAt` set on running, `closedAt` on first terminal),
  `createRunRecord` (creator-stamped container identity inside the record), the atomic write
  (`.tmp` + rename, no torn reads, no tmp residue), and `claimBranch` (the refuse-don't-clobber
  check). `makeRunId` produces `<UTC stamp>-<hex4>` — docker-name-safe, time-sortable.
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
  `.sandcastle/proxylifecycle.mjs` (never reimplements it — injectable docker runner is what
  makes it testable without a daemon) and `planEnv`/`loadForwards` from
  `.sandcastle/forwards.mjs`, returning `{ runId, network, container, env, teardown }`. The
  store (`~/.sandcastle-secrets`, override `RPI_PROXY_STORE_DIR`) alone holds the provider
  keys; the forwards manifest (`GH_TOKEN`, `TAILSCALE_AUTHKEY`, `OBSIDIAN_API_KEY`) is what
  crosses into the sandbox env — never the ambient environment, never `provider-keys.env`.
  `proxySummaryOf(handle)` is the `{ runId, network, container }` triple the run record carries.
- `spawn-one.mjs` — the orchestration: parse args → **start the credential proxy** (unless
  `--no-proxy`; a missing or invalid store refuses here with `ProxyConfigError`, before any
  record, container or network exists — the CLI prints the reason and exits non-zero) → claim
  branch → write `record.json` (queued) → running (with `proxy` = `{ runId, network, container }`
  once the sidecar is up; it stays `null` only under `--no-proxy`, so the record distinguishes a
  store failure from a container-level DNS failure) → create provider + sandbox (real worktree
  under `.sandcastle/worktrees/vito-<runId>`, on the proxy's per-run network — `llmproxy`
  resolves; models.json mounted read-only keeps the keyless sentinel) → `pi -p --mode json
  --model <ref>` with the task on stdin and `onLine` appending every raw line to
  `events.ndjson` (session id extracted from the `{"type":"session","id":…}` line) → copy the
  newest session file → done/failed by pi's exit code → with `--close` close the sandbox
  (dirty worktree preserved, clean removed) and keep the record, else stop the container and
  keep both. The proxy teardown is owned by the spawn: it runs in a `finally` on every exit
  path (success, agent failure, SIGINT via the lifecycle's own handlers) — a leak would be a
  network plus a `haproxy:3.4-alpine` container per spawn. Every record write is atomic; the
  record on disk when the agent starts already carries status running + the worktree + container
  name + proxy summary. Failure anywhere lands the record in `failed` with the reason before
  exit.

Tests: `test/*.test.mjs` (node:test, zero new deps), wired into the root `npm test` glob. The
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
```

Success signal: the run directory printed first (`record:`/`events:` lines), then the final
record JSON on stdout with status `done` or `failed`; `docker ps -a
--filter label=vito.run-id=<runId>` shows exactly one container while it runs (and after, unless
`--close`), and `docker ps --filter label=runpi.credproxy` exactly one sidecar while the proxy
is up (none after — teardown owns every exit path). The agent's model traffic rides the sidecar
(`llmproxy` network alias). `VITO_MODEL` / `VITO_IMAGE` override the defaults;
`RPI_PROXY_STORE_DIR` overrides the store. `--no-proxy` skips the store entirely (bare env, no
network, `record.proxy` null).
