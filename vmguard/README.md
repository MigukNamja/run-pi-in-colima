# vmguard

The host-side container-resource guard (map service 2, colima VM / docker): the module that bounds each sandbox container's memory in the VM and records what that container actually used. It exists because a container limit was absent — every sandbox joined the VM's single global memory pool, so one runaway process OOM-killed the kernel's favourite victims (three interactive panes and, on the way, `systemd`) instead of dying alone. The guard is started by a runner once its per-run docker network exists, runs in that runner's process, and stops with it.

## What crosses the seam

- **in:** the per-run docker network name (`startProxyLifecycle().network`) — the run's identity handle, and the only selector the guard trusts. On that network the sandbox container is the one named `sandcastle-*` (the proxy sidecar is `rpi-proxy-*`), so discovery needs no id handed over from the container side and no name the runner does not own.
- **in:** the log path the runner anchors under `.sandcastle/logs/` (never the process's incidental cwd).
- **out:** `docker update --memory 6g --memory-swap 6g <id>` against every sandbox container found uncapped — a live cgroup update of an already-running container, which is the only lever the vendored sandbox provider leaves open (`@ai-hero/sandcastle`'s `docker()` renders `run -d --name … --cpus … <image>` with no memory flag and no option to add one).
- **out:** one JSONL record per event into the runner's log: `discover` (only on a change in count), `cap-applied` / `cap-present` / `cap-failed`, `stats`, `stats-failed`, `stats-unparsed`, `discover-failed`, `stopped`. `.sandcastle/logs/` is gitignored runtime state.
- **out:** a warning line to the runner's stderr on a failed probe or a failed cap. Never a thrown error, never a non-zero exit: the guard's contract is to fail open with evidence.

## Interface

Two modules in `src/` — `vmguard.mjs` and `vmguard-docker.mjs` (the docker seam: the spawn-failure message, the `docker` result wrapper, `defaultRun`'s production `spawnSync("docker", args)`, and the format/reader pair `STATS_FORMAT` + `parseStatsLines`) — and no CLI. `vmguard.mjs` re-exports every `vmguard-docker.mjs` name, so either path imports the same surface. Its exports:

- `startVmGuard({ network, memory?, memoryBytes?, intervalMs?, retryMs?, logPath?, run?, warn?, now?, setTimeoutFn?, clearTimeoutFn?, mkdirFn?, appendFn?, autoStart?, runId? })` — starts the loop and returns `{ stop, tick, runId, logPath, cappedContainers }`. `stop()` clears the pending timer and is idempotent; `tick()` runs one pass synchronously and returns whether every discovered container is capped (the loop uses that to choose the next delay); `cappedContainers()` lists the ids seen capped. `run(args)` is the docker seam — `spawnSync("docker", args)` in production, a fake in the suite — and the timer/clock hooks exist for the same reason; so do `mkdirFn(dir)` and `appendFn(path, text)`, the log's write path. A tick buffers its events in memory and lands them in a single append at the tick's end — one mkdir and one append per tick, however many events it recorded (the one-off `stopped` record writes the same way) — so the loop's filesystem I/O is fixed per pass, not per event, and a tick's records keep their per-event order inside that append.
- Constants of record: `CONTAINER_MEMORY` (`"6g"`), `CONTAINER_MEMORY_BYTES`, `CONTAINER_NAME_FILTER` (`"sandcastle-"`), `SAMPLE_INTERVAL_MS` (10 s), `CAP_RETRY_MS` (2 s), `STATS_FORMAT`, and `parseStatsLines(text)` — the `docker stats --format` row parser, exported so the format and its reader cannot drift apart.

Several containers on the run's network are each capped and sampled in the same pass — the guard does not assume the filter proved uniqueness, it treats every match as a target. Both runners start it: the interactive TUI beside its proxy lifecycle, the AFK runner beside `startProxyLifecycle()` in the generated `.sandcastle/main.mts` — the run's docker network is the identity handle in both.

## Invariants

- **The limit is never loosened.** A container reading `0` (unlimited) or more than the target is updated; one already at or below the target is left exactly as it is and marked capped. A stricter hand-set limit is a decision this module does not overturn.
- **Discovery is retried faster than sampling.** The first tick is immediate, an uncapped or missing container retries every `retryMs`, and only a fully capped set settles onto `intervalMs` — the cap is a launch-window concern, the sampler a steady-state one.
- **Capping and sampling are independent.** A failed `inspect`/`update` does not suppress that tick's `stats`; a failed `stats` does not stop the cap retry.
- **Single-flight by construction.** Every docker call is `spawnSync` and the only scheduling primitive is one `setTimeout`, rescheduled after the tick returns — two ticks cannot overlap and two appends cannot interleave.
- **Fail open, with evidence.** Child-process errors, non-zero exits, unparsable `inspect` output, an unwritable log and a missing container are all recorded and warned; none of them throw into the runner, and none of them end the session.
- **It stops with its runner.** The loop is in-process (`stop()` in the runner's `finally`), so no detached daemon survives a session and no second session inherits a sampler.

## Error modes

- **`docker ps` fails** (daemon down, network already gone) → `discover-failed`, a warning, no cap and no stats this tick; the retry delay keeps the loop cheap until `stop()`.
- **No container yet** → `discover` with `containers: 0` once, then silence until the count changes; the retry delay applies, so the cap lands within a tick or two of the container existing.
- **`docker inspect` output unreadable** → `cap-failed` naming the raw value; the container stays uncapped and is retried, never marked capped on a guess.
- **`docker update` refused** → `cap-failed` with docker's own message, a warning, sampling continues, retry next tick.
- **`docker stats` fails or returns an unparsable shape** → `stats-failed` / `stats-unparsed`; the cap path is unaffected.
- **Lowering the limit under a container already over it** is not guaranteed to kill instantly: the kernel reclaims first and may reach a cgroup OOM kill later. That is a risk of the cap, not a behaviour this module promises.
- **The log cannot be written** → no records, no error; the guard still caps and samples.
- **Log growth is bounded by session length, not by the guard.** One `stats` record per container per tick (~230 bytes): a 10s interval yields ~8.6k records/day (~2 MB/day at one container), and the file only grows during a live session because the guard stops with its runner. No rotation is applied here — it is one small file per session under gitignored `.sandcastle/logs/`, deleted with the scaffold's logs when a human cleans up (`bin/lib/afklogrotate.sh` owns the AFK run logs, not this file).

## Index

ADR-0024 (service folders), ADR-0028 (the folder shape), ADR-0031 (the five-section contract), ADR-0025 (seam values). Tests: `vmguard/test/vmguard.test.mjs` (fake docker: exact argv, uncapped/already-capped/stricter/looser limits, transient discovery/update/stats failures, several ids, malformed output, retry-then-interval scheduling, clean stop, JSONL records, one write per tick counted through the log seams). Consumers, one per runner: `tui-run/src/tui.mts.tpl` (renders to `.sandcastle/tui.mts`) imports `startVmGuard` and starts/stops it beside its proxy lifecycle; the AFK wiring — `bin/lib/afkslice.sh`'s wiring pass — emits the import, the start beside `startProxyLifecycle()` and the `vmGuard.stop()` into the generated `.sandcastle/main.mts`. `bin/lib/shipmanifest.sh` maps the module to this folder in both ship families (`AFK_MODULES_SHIPPED` ships it to the AFK slice, the rendered set serves the interactive slice); `bin/lib/interactiveslice.sh` renders `.sandcastle/vmguard.mjs` from `src/vmguard.mjs`, the AFK slice copies the same source.
