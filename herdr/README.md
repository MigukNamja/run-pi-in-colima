# herdr

The herdr pane service's host-side reporting plane (map service 6, seam 4): the narrow broker that accepts the sandbox's authenticated pane-state reports and re-issues them to herdr, the degraded-mode ladder that engages on channel death, and the session-freshness bridge. This folder holds those tracked sources in `src/` and their suites in `test/`; provisioned repos receive the sources rendered at `.sandcastle/` (`tui.mts` imports `./herdr-broker.mjs`, `./herdr-ladder.mjs`, `./herdr-working.mjs` from beside itself) — ADR-0029, ADR-0028.

## What crosses the seam

- **lifecycle reports only:** `pane.report_agent` / `pane.release_agent` frames (the two-method allowlist), authenticated by the per-run channel token. The container dials colima's pinned gateway (`192.168.5.2:<port>`, gvproxy NATs it to host loopback); the narrow broker binds `127.0.0.1` on an ephemeral port inside the TUI runner process.
- **the channel marker:** `.sandcastle/channel-state` on the shared bind mount — `dead <ts>` on the second consecutive failed dial, `ok <ts>` on the first successful redial; the one cross-boundary signal a dead channel can still emit.
- **restore semantics:** the restore argv (`docker start` + `docker exec` + `pi --session <in-container path>`) plus the host-side `agent_session` metadata — broker-owned (dual-path session mapping, ADR-0005).
- **delivery:** `HERDR_BROKER_ADDR` + `HERDR_BROKER_TOKEN` ride the launch env — per-run, never persisted.
- **debug (opt-in):** `HERDR_FORK_DEBUG` names a file on the shared bind mount; unset, not one byte is written.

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
- **Code, other sides of the seam**: the runner that imports the modules — `.sandcastle/tui.mts`, rendered from `bin/lib/tpl/tui.mts.tpl`; the release seam `bin/lib/herdrrelease.sh` (a shipped `bin/` entry whose path is a downstream interface, ADR-0027's rule); the container-side fork `.sandcastle/.pi/extensions/herdr-agent-state.ts` — which deliberately stays in the scaffold tree: it is the seam's other side, baked into the interactive image by `bin/lib/tpl/Dockerfile.tpl`'s `COPY .sandcastle/.pi/` and provisioned into other repos by `provision_herdr_fork` (`bin/lib/interactiveslice.sh`), never overwritten (a payload-provisioning model would be its own evidence, ADR-0029).
