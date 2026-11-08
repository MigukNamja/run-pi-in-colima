# Spike note — the orchestrator cannot see or read a TUI or AFK run it did not start (#474)

Status: **spike-gate, exploratory** — no production wiring. Everything here is evidence from this
repo tree + the probe's own runs; sandbox caveats are marked.

The probe (`spike/observe-probe.mjs`) and its 22-test suite (`test/spike-observe.test.mjs`) were
removed once #474 closed: the note is the record, and the probe's four high-complexity discovery and
tail functions blocked the push gate's shape ratchet. Restore them from commits `8a17c0c1` /
`5872d32f` when re-running F5 (e.g. `git show 8a17c0c1:vito/orchestrator/spike/observe-probe.mjs`).

## Q1 — What can discover a live instance it did not start?

Three artifact families exist today, all written by the runtimes themselves (probe `list`):

| Family | Artifact | What it yields | Proven? |
| --- | --- | --- | --- |
| AFK invocation | `.sandcastle/afk.lock/` (dir) + `holder.json` + `.stale-note.json` | identity (`started`), heartbeat freshness, takeover history | yes — `afklock.mjs` heartbeat every 5s, stale at 30s |
| TUI session | `.sandcastle/sandbox-id` + `docker inspect` + `ps` (launcher process) | container id + state, host launcher pid, newest session file | yes, but see blockers B1/B2 |
| vito-spawn | `vito/orchestrator/.runs/<id>/record.json` (#472) | run id, status, worktree, branch, container name | yes — but no session-log path in the record |

**Blockers found (this is the spike's headline result):**

- **B1 — hand-started instances are unattributable.** A TUI started by hand (`bin/tui.sh`) leaves
  exactly two traces: a `tsx .sandcastle/tui.mts` host process and a `sandcastle-*` container.
  Neither carries an owner, a ticket, or a start time. Discovery can say "a TUI-shaped thing runs",
  not "which ticket / who / since when".
- **B2 — `sandbox-id` is singular.** It names the *latest* session only. Two concurrent TUI runs
  overwrite it; the probe detects this (`concurrency.ambiguous`, launcher-process count) but cannot
  enumerate both runs. Test: "two concurrent launcher processes trip the singular-sandbox-id ambiguity".
- **B3 — `sandcastle-*` containers are unlabeled.** `docker ps` cannot attribute them (test: "running
  sandcastle-* containers are counted but unattributable"). Docker labels (`--label run=…`) would fix
  B1/B3 without new daemons.
- **B4 — the AFK lock is one slot.** `afklock.mjs` holds exactly one invocation; a queued second run
  is invisible until it holds the lock. The `.stale-note.json` takeover note is the only ended-run
  trace (test: "a stale-note names the ended invocation after a takeover").

## Q2 — Observation transport

**Decision: host-local file tail** of the stream of record, poll-based (250 ms), no new transport.

- AFK stream: `.sandcastle/logs/main-sandcastle-<ts>.log` (per-run file, newest under `logs/`).
- TUI stream: `.sandcastle/pi-sessions/<latest>.jsonl` (newest; recency is an estimate, not proof).
- vito-spawn stream: the record file itself (status changes); task text is redacted to a byte count.

Rejected alternatives: `docker logs --follow` attach (long-lived attach, needs the socket held open,
no resume story), `docker events` (container-scoped, not content), an HTTP/daemon channel (new
runtime dependency — out of scope for #474 and for the orchestrator's constraints). Both runtimes
already append complete lines per event to files the orchestrator can read; the transport already
exists, so the spike adds zero writers.

## Q3 — Identity and liveness

| Kind | Identity | Liveness observable | Failure mode named |
| --- | --- | --- | --- |
| AFK | `afk-<holder.started>` | lock dir mtime < 30s | `stale-lock` (crash) — **never a pid check**: the launcher runs host-side while the agent runs in a sandbox/container, so pids live in different namespaces |
| TUI | `tui-<sandbox-id>` | container `Running=true` **and** launcher process alive | `orphaned-container` (container up, launcher gone), `container-exited`, `container-removed`, `unknown-docker` (fact undecidable → `live=null`, never guessed) |
| vito-spawn | run id from record | `record.status === "running"` | `record-terminal` |

`live` is tri-state (`true | false | null`); `null` always carries a `liveness` reason. Tests cover
every row above.

## Q4 — Host-local threat note (attacker view)

The orchestrator runs host-side with read access to `.sandcastle/` — the same files carry **full run
content**: prompts, tool results, session transcripts. Concretely:

- A compromised orchestrator can read every active run's transcript. The observation contract must
  therefore be **structural by default**: kinds, byte counts, issue numbers — never content. The
  probe's events are structurally redacted by construction (tests assert the secret marker never
  appears in `list`/`watch`/`measure` output or in any emitted event), and `classifyLine` returns
  `kind/issue/type/bytes` only.
- `docker` access is a privilege step-up (docker group ≈ root-equivalent). The probe restricts itself
  to read-only `ps`/`inspect` queries and never runs `docker exec`; a production observer should
  prefer file artifacts and drop docker entirely where file evidence suffices.
- Discovery artifacts themselves are attacker-writable (host-local): `holder.json` mtime can be
  forged. Liveness by mtime freshness is a *liveness* signal, not an *authenticity* one — fine for
  observation, insufficient for any future admission decision.

## Q5 — Backpressure, gaps, resume

The tail engine (tests: torn line, truncation, rotation, file-gone, resume, no-duplicate):

- **Torn final line**: held back until its newline arrives — an observer never sees a partial event
  (same rule `events.mjs` already applies for #472 consumers).
- **Gap markers**: truncation, rotation (inode change), file-gone each emit one `gap` event with
  `lostBytes`; after truncation/rotation the watcher re-reads from offset 0.
- **Resume**: the state line prints `offset=`; a watcher restarted `--from <offset>` re-reads nothing
  and misses nothing (test asserts every post-resume line's offset is past the resume point).
- **Sequence numbers are observer-local.** The file stream carries no seq; dedupe across observer
  restarts is by byte offset, and `seq` resets per attach. Any cross-service contract must say this
  (it matches #472's decision that seq is minted at the seam, not upstream).
- **Backpressure**: none needed at spike scale — the watcher reads capped 256 KiB chunks and emits
  classified events synchronously; a slow consumer would need a bounded queue only if events fan out
  to multiple subscribers. Not built; noted as the boundary where the spike stops.

## Q6 — Unit of observation for an AFK run

One AFK invocation = **lock heartbeat + one per-run log file + the markers it prints**. The unit is
the *invocation*, not the sandbox, not the container (there is none to name for AFK), not the worktree
(the lock's `holder.head` pins the commit). An observer attaches to the newest
`main-sandcastle-*.log`, watches lock freshness for the ended signal, and counts markers (`AFK▶ #n`,
`AFK⏸`, `AFK✘`, `AFK✔`) as the run's own progress vocabulary — the same marker contract this session
itself follows.

## Q7 — Non-goals

No control plane (no `docker exec`, no stdin writes, no signals to the run — the probe observes, it
cannot steer). No parsing or storage of run content. No cross-host discovery. No daemon, HTTP, or
database. No changes to #472/#473 deliverables, launchers, templates, or Dockerfiles.

## Measured transport cost (probe `measure`, 60 s window)

Sandbox caveat: this environment has **no docker/colima CLI** — these numbers are from a synthetic
emitter appending 8 lines/s (~104 B/line) to the observed file, real node process, real file I/O.
Host-side re-runs against live logs are follow-up F5.

| Metric | Measured (60 s window) |
| --- | --- |
| events classified | 705 events / 78,876 bytes (rate = the source, no amplification) |
| attach latency | ≤ 1 poll interval (250 ms); measured 1 ms attaching mid-stream in the suite |
| poll wakeups | 236 over 60 s (one per 250 ms tick) |
| CPU | 202 ms total (user+sys) ≈ **0.34% of one core** — idle cost is the wakeups, not the reads |

Scale check: at 10× this rate the cost is still dominated by wakeups; the capped 256 KiB chunk read
keeps a burst-absorbing tick linear in new bytes.

## Decision table

| Question | Decision | Confidence | Evidence |
| --- | --- | --- | --- |
| Can the orchestrator discover instances it did not start? | Partially — AFK and vito-spawn yes; hand-started TUIs only as anonymous shapes (B1–B4) | high | 22-test suite, probe `list` on synthetic fixtures |
| Transport | Host-local file tail on existing artifacts; no new transport | high | Q2; tail-engine tests |
| Identity | Artifact-carried ids (`holder.started`, `sandbox-id`, record id); recency-based session attribution is an estimate, flagged | high | Q3 table + tests |
| Liveness | AFK: mtime heartbeat; TUI: container state ∧ launcher process; never pid, never guessed (`null` + reason) | high | Q3 + tests |
| Redaction | Structural only (kinds, byte counts, issue numbers), by construction | high | redaction tests |
| Concurrent TUI discovery | Blocked by singular `sandbox-id` — needs a launcher contract change | high | B2 test |
| Productionization | Not in this ticket; follow-ups F1–F5 | — | below |

## Proposed follow-up tickets

- **F1 — Discovery labels for TUI runs** (launcher contract, smallest viable fix for B1/B2/B3):
  `bin/tui.sh` / the launcher stamps a per-run id (docker `--label run=<id>` and/or
  `.sandcastle/runs/<id>.json` with start time + ticket). Observation then attributes every container
  and process without new daemons.
- **F2 — AFK lock carries its stream path**: `holder.json` gains the per-run log filename, so
  discovery resolves the exact stream instead of newest-file guessing.
- **F3 — #472 record.json gains `sessionLog`**: vito-spawn discovery then resolves the run's transcript.
- **F4 — Shared structural event vocabulary**: the observation kinds (`line`, `type:*`, `marker:*`,
  `gap`, `ended`) formalized next to `events.mjs`'s seq/torn-line contract so orchestrator consumers
  and observers agree.
- **F5 — Host-side measurement re-run**: the 60 s transport numbers against live AFK/TUI logs on the
  Mac host (this sandbox cannot run docker); fold results into F1's ticket.
