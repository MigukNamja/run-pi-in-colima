# herdr

The herdr pane service's host-side reporting plane (map service 6, seam 4): the narrow broker that accepts the sandbox's authenticated pane-state reports and re-issues them to herdr, the degraded-mode ladder that engages on channel death, and the session-freshness bridge. This folder holds those tracked sources in `src/` and their suites in `test/`; provisioned repos receive the sources rendered at `.sandcastle/` (`tui.mts` imports `./herdr-broker.mjs`, `./herdr-ladder.mjs`, `./herdr-working.mjs` from beside itself) — ADR-0029, ADR-0028.

## What crosses the seam

- **lifecycle reports only:** `pane.report_agent` / `pane.release_agent` frames (the two-method allowlist), authenticated by the per-run channel token. The container dials colima's pinned gateway (`192.168.5.2:<port>`, gvproxy NATs it to host loopback); the narrow broker binds `127.0.0.1` on an ephemeral port inside the TUI runner process.
- **the channel marker:** `.sandcastle/channel-state` on the shared bind mount — `dead <ts>` on the second consecutive failed dial, `ok <ts>` on the first successful redial; the one cross-boundary signal a dead channel can still emit.
- **restore semantics:** the restore argv (`docker start` + `docker exec` + `pi --session <in-container path>`) plus the host-side `agent_session` metadata — broker-owned (dual-path session mapping, ADR-0005).
- **delivery:** `HERDR_BROKER_ADDR` + `HERDR_BROKER_TOKEN` ride the launch env — per-run, never persisted.
- **debug (opt-in):** `HERDR_FORK_DEBUG` names a file on the shared bind mount; unset, not one byte is written.

## Interface

Sixteen modules in `src/` and no CLI: the two siblings `herdr-ladder.mjs` and `herdr-working.mjs`, and the broker as a package — `herdr-broker.mjs` is a 53-line entry that wires the modules below and re-exports the frozen public surface, each sibling owns one responsibility, and every one of them closes over a single explicit state object (`createContext`) instead of a 520-line function's closure. The split (#409) is navigational: no cap, timeout, log line, refusal or reply frame changed. The only consumer outside the folder is the wiring `.sandcastle/tui.mts` (tracked; rendered from `tui-run/src/tui.mts.tpl`), which imports `isSessionWorking`, `sessionsDir`, `startHerdrBroker` and `startHerdrLadder`. The tracked `.sandcastle/herdr-*.mjs` are render artifacts, not consumers: `bin/lib/interactiveslice.sh` renders every one of them through `render_template` with no substitution pairs (an explicit ordered list — a missing source dies; a leftover `__NAME__` placeholder fails the render) — the modules resolve every path at runtime from `import.meta.url` (`sessionsDir()` → `.sandcastle/pi-sessions`; the ladder's marker default → `.sandcastle/channel-state`), so each render is a verified copy. The seam values the *wiring* needs (`__SEAM_WORKSPACE__` for the container-side paths) are substituted into the `tui.mts` render per `bin/lib/seamcontract.sh`. Vocabulary lives in `GLOSSARY.md` (narrow broker, channel marker, degraded-mode ladder, restore argv, error frame, held frame); this section states the contracts, not the history.

The broker package, module by module — the responsibility each file owns, not a call order:

- `herdr-broker.mjs` — the entry: option handling, the fail-closed refusal, and the public re-exports (`startHerdrBroker`, the nine helpers, the constants); nothing else.
- `herdr-broker-wire.mjs` — the wire vocabulary: `HELLO_METHOD`, `ALLOWED_METHODS`, `ALLOWED_STATES`, `STRIPPED_KEYS`, the caps and timeouts, `CONTAINER_SESSION_DIR`, `RESUME_HINT`, `generateToken`, `constantTimeEqual`, `errorFrameLine`.
- `herdr-broker-resume.mjs` — the restore leg's pure parts: `resumeArgvRejection`, `sessionPrefixHolds`, `sessionPaths`, `buildResumeArgv` and their limits.
- `herdr-broker-report.mjs` — `sanitizeReport`, the per-frame rewrite and state validation.
- `herdr-broker-inspect.mjs` — `classifyInspectOutcome` and the one-shot `docker inspect` probe.
- `herdr-broker-context.mjs` — the state object the closure used to hide: counters, caps, the held/paused flags, session state, timers, the audit `log` sink, and `degradeOnce`.
- `herdr-broker-auth.mjs` — the hello gate (`handleHello`) and the reject helpers.
- `herdr-broker-connection.mjs` — the per-connection reader: the inbound buffer cap, the frame cap, line splitting, and dispatch to auth then the request gate.
- `herdr-broker-request.mjs` — the request gate: the method allowlist, `sanitizeReport`, and the paused/held branch.
- `herdr-broker-upstream.mjs` — the upstream dialer (its timeout and error frames) and `forwardAllowed` with the post-forward `paneHeld` latch.
- `herdr-broker-pause.mjs` — the ladder gate: `pause`, `resume`, `refuseHeld` and the latest-wins hold.
- `herdr-broker-session-meta.mjs` — the restore leg's stateful half: the session-file poll, the container id read, `reportSessionMeta` with its paused-generation latch, and the poll's lifecycle.
- `herdr-broker-watchdog.mjs` — the container-removal watchdog: the strike/confirm policy and its timer.
- `herdr-broker-listen.mjs` — the listener lifecycle: bind, `listening`/`error`, `rebind`, `stop`, and the returned handle.

`herdr/test/herdrbroker.test.mjs` and `herdr/test/herdrrestore.test.mjs` are the package's owners; both load it through a temp copy of every `herdr-broker*.mjs` file, so a module that stops shipping fails them.

**`startHerdrBroker({ socketPath, paneId, … })`** (herdr-broker.mjs) — the narrow broker: binds `127.0.0.1` on an ephemeral port inside the TUI runner process and returns a promise. `tui.mts` awaits it before the container exists, and starts it only when the pane env says herdr is present (`HERDR_ENV=1` + a pane id) and the launch is fresh — never on `--attach`.

- **Options**: `socketPath` (herdr's unix socket from `HERDR_SOCKET_PATH`; host-side only, the container never sees it) and `paneId` are required; `dialHost` is the pinned colima gateway `192.168.5.2` the container dials (gvproxy NATs it to host loopback); `sessionsDir` + `containerIdPath` feed the restore leg (`.sandcastle/pi-sessions` and `.sandcastle/sandbox-id` at the call site; absent or prefix-failing, restore degrades loudly and herdr restores a plain shell); `containerSessionDir` is the in-container session path (default `/home/agent/workspace/.sandcastle/pi-sessions`); `term`/`colorterm` are baked into the restore argv's `docker exec`; `sessionPollMs` 2000, `containerRemovalPollMs` 10000, `upstreamTimeoutMs` 5000; the caps `maxConnections` 16, `maxFramesPerConnection` 128, `maxBufferBytes` 1 MiB; `inspectContainer` (the `docker inspect` test seam); `onUpstreamFailure` (wired to the ladder's engage); `log` (the audit sink — `tui.mts`'s ISO-timestamped `brokerLog`; default no-op).
- **Returns** `{ port, addr, token, pause, resume, isListening, rebind, stop }`. `addr` = `<dialHost>:<port>` and `token` (32 random bytes, hex) are exactly what `tui.mts` forwards into the container env as `HERDR_BROKER_ADDR` / `HERDR_BROKER_TOKEN` — per-run, never persisted. `pause`/`resume` are the ladder's quiescent-handover primitives (a held frame forwards with a fresh seq on resume); `rebind` re-listens on the same port after a listener error — the recovery rebind, because the fork's baked addr:port never changes mid-run; `stop` tears everything down, invoked by the removal-keyed watchdog at confirmed container removal.
- **Declines to start** — resolves `undefined` with one loud `FAIL CLOSED` log line when `socketPath` or `paneId` is missing, or when the `127.0.0.1` bind fails; never a widened bind. `tui.mts` then hands the ladder no broker and the scrape tier runs from t0.
- **Refusal semantics once up** — hello auth constant-time-compares the per-run token (`broker.hello`); a bad token relays `unauthorized`; a non-allowlisted method (`pane.report_agent` / `pane.release_agent` only) relays `method_not_allowed`; a frame failing `sanitizeReport` relays `invalid`; the caps relay `cap_exceeded` / `inbound_overflow`; an unreachable or hung upstream relays `upstream_failed` / `upstream_timeout`. Every finished request gets exactly one reply frame — never silence.

**`startHerdrLadder({ broker, paneId, socketPath, markerPath, working, run, … })`** (herdr-ladder.mjs) — the degraded-mode ladder; throws when `paneId`, `run` or `working` is missing. It polls every `pollMs` (`DEFAULT_POLL_MS` 2000) and decides the tier from the channel marker (default `markerPath`: `.sandcastle/channel-state` beside the module) plus the broker's health: a fresh `dead` write this run engages the fallback tier — the scrape tier, driving the `herdr` CLI through `run` under the `custom:pi-colima-fallback` source, state only, never session/resume metadata; recovery needs the broker healthy (listener up or rebound, marker `ok`, upstream probe passing) held for `stabilizeMs` (`DEFAULT_STABILIZE_MS` 5000) before the quiescent handover back. Returns `{ tier, upstreamFailed, stop }` — `stop` releases **both** sources (rows are sticky; per-pane agent slot, `GLOSSARY.md`) and is wired to exit/SIGINT/SIGTERM.

**`isSessionWorking(dir, nowMs, quietMs)` / `sessionsDir()`** (herdr-working.mjs) — the session-freshness bridge the fallback tier reads state from: `sessionsDir()` resolves `.sandcastle/pi-sessions` beside the module; "working" means the newest `*.jsonl` session mtime sits within the quiet window `QUIET_MS` (8000 ms) of `nowMs`. A freshness proxy, not a state claim — a moved session file says activity, nothing about what pi is doing.

**The rewriting/restore primitives** — the four the invariants describe by behaviour, pinned by name in `herdr/test/`:

- `sanitizeReport(raw, { paneId, source, agent, nextSeq, requireState })` — the per-frame rewrite: strips `agent_session_id`/`agent_session_path`/`resume_argv` (the broker-side half of the double strip), force-rewrites `pane_id`/`source`/`agent`, stamps `seq` from the forward-time monotonic stream, validates `state` against the allowlist (`idle`/`working`/`blocked`/`unknown`).
- `sessionPaths({ hostSessionsDir, sessionId, containerSessionDir })` — the dual-path session mapping: filename-safety and prefix-holds checks in, `{ hostPath, containerPath }` out.
- `buildResumeArgv({ containerId, containerPath, term, colorterm })` — the restore argv: `docker start` + `docker exec -it` (+ `TERM`/`COLORTERM` when sane) + `pi --session <in-container path>`, an echo of the `bin/tui.sh` remedy on failure; validated ≤64 args / 8 KiB, apostrophe-free, plain command name.
- `classifyInspectOutcome(outcome)` — the removal watchdog's verdict over a `docker inspect` result: `exists` / `removed` / `error` (a timeout is an error; two consecutive `removed`, one interval apart, confirm removal).

**The env set** — in, read from the pane env herdr sets when `bin/tui.sh` runs inside a herdr pane: `HERDR_ENV` (`1`, the wiring gate), `HERDR_PANE_ID`, `HERDR_SOCKET_PATH` (the host-side socket path — it never reaches the container). Out, forwarded by `tui.mts` into the launch env: `HERDR_BROKER_ADDR`, `HERDR_BROKER_TOKEN`, plus `HERDR_ENV`/`HERDR_PANE_ID` and `HERDR_CHANNEL_MARKER` (the marker's path on the shared bind mount). Debug: `HERDR_FORK_DEBUG` — set, it is forwarded pointed at `.sandcastle/logs/herdr-fork.log`; unset, the fork writes nothing.

**State the service owns**

- `.sandcastle/channel-state` — the channel marker (shared bind mount; `HERDR_CHANNEL_MARKER`): first line `dead <epoch-ms>` or `ok <epoch-ms>`, written by the in-container fork — `dead` exactly once on the second consecutive failed dial, `ok` on the first successful redial; the ladder reads it each poll and acts only on a fresh write this run. A dead channel's only remaining signal.
- `.sandcastle/logs/herdr-broker.log` — the broker's audit trail: one ISO-timestamped line per forward (method/state/seq/pane after rewrite), per rejection (bad token, disallowed method, bad state, the caps) and per tier transition with its triggering signal; written by `tui.mts`'s `brokerLog` sink (the `log` option's default is a no-op).
- `.sandcastle/logs/herdr-fork.log` — the fork's opt-in debug log: one line per load/state-change/dial/marker-write; off by default, and the channel token is never logged.

## Invariants

- Never raw `herdr.sock` in the container, never socat passthrough, never `0.0.0.0`/LAN binds, never persistent secrets (ADR-0005's standing scope boundary).
- The in-container client is the repo-owned fork, transport-only vs the official herdr integration: endpoint substitution, hello auth, session-ref strip, channel marker, opt-in debug log — nothing else (`.sandcastle/.pi/extensions/herdr-agent-state.ts`).
- The broker owns pane state: forced rewrites of `pane`/`source`/`agent`, forward-time `seq` rewrite, the fork-side + broker-side double strip of session/resume metadata — identity forgery, cross-pane reports and metadata smuggling are structurally impossible.
- A recovered broker rebinds the fork's exact baked addr:port (recovery rebind); the removal-keyed watchdog ends the listener at confirmed container removal.
- The tracked `.sandcastle/herdr-*.mjs` are rendered copies of this folder: edit here and re-provision (`bin/init-repo.sh`); `test/servicefolder.test.mjs` refuses drift byte-for-byte.

## Error modes

- Dead channel → marker `dead` → the degraded ladder engages (scrape tier); on recovery, quiescent handover back to the broker tier.
- A herdr restart kills the TUI and its panes — the next run is fresh (per-run token rotation is structural, not procedural).
- Supervisor restart → the in-container restore leg relaunches the conversation.
- Bind failure or a missing `HERDR_SOCKET_PATH` → the broker does not start; the ladder runs from t0 (fail-closed, never a widened bind).

## Index

- **ADRs**: 0005 (the broker owns pane-state reporting; dual-path session mapping), 0024 (service folders, one service at a time), 0026 (four trees stand), 0028 (`src/` + `test/`), 0029 (this folder).
- **Map**: `docs/architecture/domain-map.md` seam 4 (Sandboxes ↔ herdr) — the seam's contract of record; this README carries the pane-service detail.
- **Spec**: `docs/specs/secure-herdr-channel.md` (ratified design; §3 broker, §4 restore, §5 ladder, §7 observability).
- **Tests**: `herdr/test/herdrbroker.test.mjs` (broker + token + rewrites), `herdr/test/herdrrestore.test.mjs` (restore argv + session mapping), `herdr/test/herdrladder.test.mjs` (degraded ladder), `herdr/test/herdrrelease.test.mjs` (release seam), `herdr/test/herdrworking.test.mjs` (session-freshness bridge), `herdr/test/herdrdocs.test.mjs` (README §7/§9 duties), `herdr/test/herdrtitle.test.mjs` (the argv0 gate); guards `test/servicefolder.test.mjs` and `test/testglob.test.mjs`; consumers `test/interactiveslice.test.mjs` (the render), `test/templategolden.test.mjs` + `test/scaffoldjs.test.mjs` (golden bytes + `node --check`), `test/tsxprobe.test.mjs`.
- **Operator duties (pointed, never copied — ADR-0031)**: the operator-facing duties live in the root `README.md`'s "Herdr pane reporting" section — §7 observability (the broker log's inventory, the opt-in fork debug log, the marker as the both-sides health surface) and §9 (what herdr shows, what `blocked` means, the in-container restore and its opt-out, the known limitations, troubleshooting) — enforced there by `herdr/test/herdrdocs.test.mjs`; this contract says where they live and does not restate them.
- **Code, other sides of the seam**: the runner that imports the modules — `.sandcastle/tui.mts`, rendered from `tui-run/src/tui.mts.tpl`; the release seam `bin/lib/herdrrelease.sh` (a shipped `bin/` entry whose path is a downstream interface, ADR-0027's rule); the container-side fork `.sandcastle/.pi/extensions/herdr-agent-state.ts` — which deliberately stays in the scaffold tree: it is the seam's other side, baked into the interactive image by `bin/lib/tpl/Dockerfile.tpl`'s `COPY .sandcastle/.pi/` and provisioned into other repos by `provision_herdr_fork` (`bin/lib/interactiveslice.sh`), never overwritten (a payload-provisioning model would be its own evidence, ADR-0029).
