# Spec: Secure two-way Herdr channel (interactive slice)

**Status:** **Ratified** — signed off by the user 2026-10-18 (review ledger + resolution on [#54](https://github.com/MigukNamja/run-pi-in-colima/issues/54); wayfinder map [#48](https://github.com/MigukNamja/run-pi-in-colima/issues/48)).
**Scope:** decision-complete design for the build effort. This document changes no code.
**Companions:** [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) · [install-refactor spec](install-refactor.md) · [GLOSSARY.md](../../GLOSSARY.md)
**Research:** branches `research/herdr-agent-detection-in-colima` (ground truth, §-cited as GT), `research/herdr-report-resume-api` (API facts, §-cited as API), `research/herdr-socket-security-upstream` (upstream posture, §-cited as UP) · prototype `prototype/broker-channel` (throwaway branch, never merged — all live claims below are prototype-proven, ticket #53).

## 1. Purpose

Specify **secure, authoritative two-way Herdr communication** for the interactive TUI slice: pi inside the Sandcastle/Colima container reports its real lifecycle — including `blocked` — through an authenticated narrow broker (never a raw herdr.sock in the container); the host keeps prompt/input and gains **automatic in-container session restore** after a herdr restart; the shipped Wiring 1 bridge remains as the degraded-mode fallback; the spec carries the upstream socket-hardening proposal (Appendix A). "Two-way" means authoritative in both directions: container→host lifecycle states, host→container prompt + restore. This spec produces the design only — build work becomes later tickets.

Everything here is either a settled decision (map #48: broker architecture, restore semantics, arbitration rules, prototype findings) or a herdr-0.9.3-pinned API fact from the research branches. Where the prototype **revised** a grilling decision, the revision is stated inline with its evidence.

## 2. Architecture at a glance

One host process — the TUI wrapper (`tui.mts`, run by `bin/tui.sh`) — owns everything on the host side; one repo-owned extension copy lives in the container:

```
┌ macOS host ─────────────────────────────────────────────────────────┐
│  herdr server ◄──herdr.sock── TUI wrapper (tsx .sandcastle/tui.mts) │
│   ▲    ▲                        ├─ broker tier: net.Server         │
│   │    │ mtime-watcher           │    binds 127.0.0.1:<ephemeral>   │
│   │    │ (fallback tier,          ├─ fallback tier: session-mtime   │
│   │    │  renamed source)         │    watcher (Wiring 1, evolved)   │
│   │    │                          └─ restore-argv builder + release/ │
│   │    │                             INT trap (existing path)         │
│   │    └── herdr pane report-agent (CLI/socket)                     │
└──────┼─────────────────────────────┼─────────────────────────────────┘
       │ gvproxy user-v2 NAT         │ NDJSON/TCP + per-run token
       │ (container dials 192.168.5.2│ (fork bakes addr at load)
       │  → host loopback)           ▼
┌ Colima VM ──────────────────────────────────────────────────────────┐
│  sandbox container: pi + repo-owned forked extension                │
│  (endpoint substitution ONLY: unix socket path → host:port from env)│
└─────────────────────────────────────────────────────────────────────┘
```

Component inventory:

| Component | Where | Source string | Notes |
|---|---|---|---|
| Broker tier | in-process in `tui.mts` | `custom:pi-colima` (inherited) | authoritative; reports state **and** session/resume metadata |
| Fallback tier | in-process in `tui.mts` (existing Wiring 1 bridge, evolved) | `custom:pi-colima-fallback` (renamed) | scrape-shape; state only, never resume/session |
| Forked extension | container, synced per TUI start | — (its frames are rewritten) | endpoint-substitution-only diff vs official |
| Restore argv | built + reported by the broker | — | `sh -c` wrapper running `docker exec … pi --session …` on the host |

Per-run independence is by construction: each TUI run has its own broker port, own token, own pane (concurrent sandboxes need no multiplexing at v1).

## 3. The authoritative tier: fork → narrow broker

### 3.1 Broker lifecycle — in-process in the TUI wrapper

The broker is a `net.Server` owned by the same host process that runs the whole session (`tui.mts`). It shares the existing release/trap teardown path; no child process, no daemon, no supervision. *Rejected:* standalone child (supervision + token handshake + reaping for crash isolation the crash posture doesn't need); standalone daemon (a herdr-authority holder living outside the TUI lifecycle widens the surface this architecture narrows, and per-run token rotation forces re-handshake every run anyway).

### 3.2 Bind address and port — 127.0.0.1 (recorded revision of the grilling decision)

The architecture grilling (#51, cluster 2) specified "bind the discovered vmnet gateway address only". **The prototype live-revised this (ticket #53, v2 run) — recorded here as a revision, not a silent overwrite:** the macOS host has **no 192.168.5.2 interface** — `bind` fails with `EADDRNOTAVAIL` because the gateway address exists only inside the VM's routing. The broker therefore binds **`127.0.0.1`** on an **ephemeral port** (read back after bind, exported into the container env). The container dials `192.168.5.2:<port>` — colima's pinned user-v2 gateway (API §3) — and gvproxy's NAT forwards to host loopback. This is *narrower* than the original decision: the listener is invisible beyond the host itself, so the revision satisfies #51's intent (no LAN exposure) by a stricter means. #51's original text stands as the audit trail; the map records the revision.

Fail-closed rules: bind failure, or a missing `HERDR_SOCKET_PATH`, means the broker does not start — one loud log line, the fallback tier runs from t0. Discovery failure must never widen the bind. No `0.0.0.0`, no LAN bind, ever.

### 3.3 Channel authentication — per-run env token, plaintext on vmnet

A **256-bit random token** (`node:crypto` `randomBytes`) per TUI run: generated at startup, handed to the broker, delivered into the container through the existing `passthroughEnv` exec path (`-e` flags on the pi exec) as `HERDR_BROKER_TOKEN`, alongside `HERDR_BROKER_ADDR` (the baked `192.168.5.2:<port>`), verified per connection at hello with a constant-time compare. **Rotation is structural:** every TUI start re-keys; a herdr restart kills the TUI (all pane processes), so the next run is fresh. Nothing persists — the ADR-0002 env posture, exact fit.

**Plaintext NDJSON + token, no TLS:** the vmnet bridge is host-private (host ↔ VM); sniffing or injecting on it already implies host or VM compromise, at which point herdr.sock itself is lost; per-run TLS certs would add key-trust machinery against the env posture. *Honest threat note:* the token gates the VM subnet, not the container's own processes — the user controls those anyway.

### 3.4 Wire protocol — herdr-frame passthrough through a minimal fork

The repo-owned in-container extension differs from the official one **only in endpoint substitution** (`HERDR_SOCKET_PATH` unix path / win32 pipe → `HERDR_BROKER_ADDR` `host:port`) and keeps speaking herdr's native newline-delimited frames — byte-compatible over TCP (API §2.2). The fork parses the address explicitly (a bare string to `net.createConnection` is a unix path — prototype lesson); its fire-and-forget retry (two-strike) is preserved and drives the channel marker (§5.2). The broker parses those frames, enforces §3.5, forwards upstream as a direct herdr.sock client, and relays herdr's ack/error responses back — the extension's any-response-resolves semantics get real acks for free. *Rejected:* a custom repo protocol (bigger diff, second dialect, zero security gain); HTTP (heavier framing for fire-and-forget reports); socat passthrough (exposes the unauthenticated herdr.sock — GT §4.2, §7).

### 3.5 Authorization — allowlist, forced rewrite, seq rewrite, double strip

Only `pane.report_agent` and `pane.release_agent` pass. The broker **force-rewrites** `pane_id` (the TUI's pane), `source` (`custom:pi-colima`), and `agent` (`"pi"`) regardless of frame contents; validates `state` against the enum (`idle|working|blocked|unknown`); and **rewrites `seq` at forward time** to `Date.now()` — prototype-proven necessity: the fork's `Date.now()*1000` seqs would otherwise permanently dominate the shared `custom:pi-colima` seq gate (a per-source monotonic stream, GT rule 3 — small-seq reports after a high-seq one go silently dead).

`agent_session_id` / `agent_session_path` / `resume_argv` are stripped **twice** — fork-side (repo-owned copy) and broker-side (defense in depth). Session/resume metadata is **sole broker ownership** (§4.3); the fork is a dumb authenticated relay for state. Unknown methods get an error frame and a log line; cheap per-connection caps ride along as hardening — a frame count and an inbound byte cap (default 1 MiB, #302) enforced before authentication, so a newline-less flood is closed with `inbound_overflow` named instead of buffered without bound. A container process therefore cannot forge another source, another pane, or smuggle session/resume metadata.

### 3.6 Fork ownership and sync

The fork lives in the repo's loose-extension set (`.sandcastle/.pi/extensions/herdr-agent-state.ts`), synced into the container by the existing per-TUI-start extension sync (no rebuild). The diff vs the official extension is reviewable as a few-line endpoint-substitution change — a review gate, not a runtime check. *Open (map fog):* how the repo-owned copy tracks upstream `herdr integration install pi` updates (version-header drift, cadence) — §10.

## 4. Two-way, host → container: prompt + automatic in-container restore

### 4.1 Prompt path

`herdr agent prompt` already works against the row once it is authoritative: the prototype proved the broker-reported row is indistinguishable from a screen-detected one (same `agent list` shape, focused-pane semantics intact). No new machinery; the existing `agent_prompt_stalled` caveat applies (a timeout does not prove no input was sent — read the agent before re-prompting, GT §7).

### 4.2 Restore argv — resilient `sh -c` wrapper

`resume_argv = ["sh", "-c", <script>]`: `sh` is a plain PATH command (admissible per the resume-argv rules, API §1.3). The apostrophe-free, double-quoted script (≤64 args / 8 KiB — checked by the builder) does:

1. `docker start` the sandbox container (idempotent — survives a stopped-but-existing container after a colima/host restart),
2. `docker exec -it` with baked `TERM`/`COLORTERM` defaults,
3. `pi --session /home/agent/workspace/.sandcastle/pi-sessions/<id>.jsonl` (the in-container session path; flag verified against pi 1.3.0's CLI),
4. on failure, echo a clear "re-run `bin/tui.sh`" message before exiting.

*Retreat* if the prototype shows herdr shell-wraps the argv in a way that breaks nesting: the minimal direct `docker exec` argv (first word `docker` is a plain PATH command, admissible).

### 4.3 Ownership — the broker constructs and reports session metadata

The broker natively owns the container name (it runs in the process that created the session), the host repo path, and the session-dir mapping; it constructs and reports both `resume_argv` and `agent_session` metadata. Resume precedence rides the authority-holding source; the broker is the expected holder (constrains the fork to state-only). Mechanics: report the argv **alongside/after the first state report** (the source must hold the pane first, else `resume_not_accepted`); refresh when the session file changes (new session → new paths; per-source seq stays monotonic).

### 4.4 Dual-path session mapping

A sandbox session file has two equally valid names: `agent_session_path` carries the **host-side** path (herdr's staleness/metadata checks run on the host); the argv's `--session` argument carries the **in-container** path (`/home/agent/workspace/.sandcastle/pi-sessions/<id>.jsonl` — fixed by the scaffold). One prefix rewrite, asserted at broker startup; degrade with a log line if it doesn't hold.

### 4.5 Posture — always-on, herdr-level opt-out

Restore reporting activates whenever the interactive slice runs inside a herdr pane; no new repo flag or env (ADR-0002 posture untouched). The off switch is herdr's own `[session] resume_agents_on_restore = false` — documented user-facing (§9).

### 4.6 Post-restore state authority — degraded, documented

A herdr restart kills the pane processes (bridge included), then re-runs the persisted argv on the host: the restored pane gets the conversation in-container but **loses classification** (foreground is `sh`/`docker`; screen detection cannot read pi 1.3.0's out-of-grid spinner). The spec promises conversation continuity and documents the degradation. A wrapper-embedded mini-reporter is a candidate enhancement — *deferred* (§10), keeping v1 to a single reporting source per tier.

### 4.7 Lifecycle rules

- **Normal TUI exit** releases the pane (dropping the resume command) → a later herdr restart restores a plain shell — desired, no ghost pi.
- **Crashed TUI** (no release) → herdr relaunches pi in-container unattended, sitting idle — acceptable.
- **Mid-turn herdr restart** loses the in-flight turn (pi persists session state at submission/completion) — documented known loss.
- **No host-side pi fallback, ever** (ADR-0002: keys never leave the env/container path).

## 5. Degraded ladder, handover, recovery

### 5.1 Tiers and sources

Broker tier = `custom:pi-colima` (inherited from the shipped bridge — same bridge, evolved). Fallback tier = the Wiring 1 session-mtime watcher, renamed `custom:pi-colima-fallback`. Independent per-source seq streams (arbitration GT rule 3) — a boundary violation cannot cross-contaminate counters; both streams are timestamp-based (`Date.now()`), which is the safe scale. The fallback never reports `resume_argv`/`agent_session` (sole broker ownership).

### 5.2 Engage signals — three, any one suffices

1. **Upstream failure** — the broker's herdr.sock connection dies or forwards error.
2. **Container-side channel death** — the fork writes the **channel marker** on the shared bind mount (`.sandcastle/channel-state`): `dead <ts>` on the **second consecutive failed dial**, flipped to `ok <ts>` on the **first successful redial** — exactly one write per transition, no spam (prototype-proven; the one cross-boundary signal a dead channel can still emit).
3. **Broker never started** — discovery/bind failure (§3.2).

Any signal → **quiesce the broker tier including release** (drops the resume command — correct for degraded posture) → the fallback tier begins reporting.

### 5.3 Quiescent handover, both directions (arbitration-mandated)

The outgoing tier **fully stops — terminate, not demote — before the incoming tier's first report** (GT: while any source reports, screen detection is suppressed for the whole pane; a laggy zombie writer both flaps the state and kills the fallback path). Single writer per tier, mandatory. Same agent label and state vocabulary across tiers. **Recovery:** broker healthy *and* marker `ok` for a short stabilization window → stop the fallback first → broker resumes.

### 5.4 Recovery rebind

The fork bakes the broker address at load and never re-reads it — a recovered broker must **rebind the exact addr:port** the fork dials (`--port <the read-back port>`), or the channel can never reconnect (prototype v4 failure, v6 fix). On successful redial the fork writes marker `ok` and resumes forwarding; its reports reclaim the per-pane row.

### 5.5 Releases — per-source, both sources

Releases are per-source and emit no state event while another source holds (GT rule 4); reported rows are **sticky** — no idle safety net clears them while the pane shows an agent (prototype v5 ghost-row finding). Tier changes and teardown therefore release **both** sources (`custom:pi-colima` *and* `custom:pi-colima-fallback`). The per-pane row is a single agent slot: any accepted report replaces it wholesale — which is why handover ordering, not arbitration, is the correctness mechanism.

### 5.6 Crash window — accepted and documented

A hard TUI crash kills the in-process broker: no release, the pane slot keeps the last real state. Self-healing is probe-proven: the idle safety net clears it in ≤ ~1 s once pi's turn ends (lingers on a busy pane — documented), and the next run's first accepted report rewrites the slot wholesale. *Rejected:* a watchdog (dies with the TUI — same blast radius — or becomes the daemon §3.1 ruled out).

## 6. Security analysis

**What a compromised container can do:** send authenticated lifecycle frames for its own pane only — the broker rewrites pane/source/agent/seq and strips session metadata, so the frames cannot forge identity, cross panes, smuggle resume state, or invoke any other herdr method (allowlist). The container holds no socket credential: herdr.sock is unreachable (macOS unix sockets do not traverse virtiofs — colima#997 — and no bind-mount is attempted).

**What it still cannot be prevented from doing (explicit scope boundary):** a compromised container owns its own TTY — it can inject input into its own pi session. The broker narrows the *herdr* surface; it does not and cannot police the TTY. Stated in the spec so the security claim is precise.

**Link and socket posture:** plaintext NDJSON + per-run token over the host-private vmnet bridge (§3.3); the token's honest scope (VM subnet, not the container's own processes); herdr.sock itself remains unauthenticated upstream — the structural local mitigation is this broker, and the structural fix is the upstream proposal (Appendix A). **Never:** raw herdr.sock in the container; socat passthrough; `0.0.0.0`/LAN binds; persistent secrets.

## 7. Observability

Source identity is invisible in `agent list` (GT rule 6), so **broker-side logging is the audit trail, not a nicety**: every forward (method/state/seq/pane post-rewrite), every rejection (bad token, disallowed method, bad state), every tier transition with its triggering signal. The channel marker is the health surface readable from both sides of the boundary. The fork gains an opt-in debug log (`HERDR_FORK_DEBUG` → bind mount, one line per load/state-change/dial/marker-write) — the prototype's diagnostic channel, off by default.

## 8. Acceptance criteria

**Offline unit tests** (`test/*.test.mjs`, `node --test`, repo convention):

1. Restore-argv builder as a pure function: herdr admissibility rules (apostrophe-free, ≤64 args, ≤8 KiB, first-word PATH command), quoting, dual-path mapping (host path in `agent_session_path`, in-container path in argv).
2. Broker sanitizer: forced rewrite of pane/source/agent/**seq**; double strip; state-enum validation; allowlist (unknown methods rejected); constant-time token verify; per-connection caps (frame count, inbound bytes).
3. Ladder state machine: each engage signal → quiesce-with-release → fallback; recovery requires healthy + marker `ok` + stabilization window; handover ordering (outgoing stops before incoming's first report); both sources released on tier change.
4. Fork review gate: the diff vs the official extension is endpoint-substitution-only (checked in review, not runtime).

**Live Colima e2e checklist** (the prototype's proven scenarios plus the restore leg):

1. Broker row appears in `agent list`, indistinguishable from screen-detected panes; **`blocked` state surfaces** — trigger: the advisor **loop gate** (three identical tool calls, sabotaged advisor endpoint in the scratch container), the only `herdr:blocked` emitter in the image (pi core never emits `blocked` for approval/ask-user prompts — §9). **Tested live 2026-10-18** (kit `prototype/broker-channel` @ `f914fe0`): fork log `state -> blocked (Advisor gate provider-error: Advisor model not found: bogus/no-such-model)`, broker forward `state=blocked`, row `agent_status: blocked`, state persisted ~35 s until session end; bundles + analysis posted on #54.
2. `kill -9` the broker → marker `dead` written once; pi keeps completing turns, zero client errors; fallback tier engages (renamed source).
3. Recovery broker rebinds the exact addr:port → marker flips `ok`, fork's reports flow, fork reclaims the row; no dial errors after the rebind.
4. Handover quiescence: no state flap during either transition; single writer at all times.
5. herdr server restart → the same session is restored **in-container** (`pi --session` on the in-container path); stopped-container auto-start works; removed-container → plain shell with the clear "re-run `bin/tui.sh`" message.
6. Normal TUI exit → release; a later herdr restart then restores a plain shell (no ghost pi).
7. Negative probes: wrong-token / disallowed-method / bad-state all rejected; a container-frame spoof attempt is neutralized by the rewrite (source, pane, agent, seq all forced).
8. ADR-0002 posture unchanged: no new persistent secrets; container env carries only the run-scoped broker vars; no host-env inheritance (existing negative test still passes).

## 9. User-facing documentation duties

- The restore opt-out: `[session] resume_agents_on_restore = false` in herdr's config — what it does, when to want it.
- What herdr shows: the pane row is pi's real state (incl. `blocked`); reported rows persist until release (sticky-row semantics); after a herdr restart the restored pane shows the conversation but degraded classification until the wrapper is re-entered.
- Known limitations: mid-turn herdr restart loses the in-flight turn; the crash window (§5.6); `agent_prompt_stalled` caveat (read the agent before re-prompting).
- What `blocked` means: it surfaces **only** on advisor-gate events — the `herdr:blocked` pi-event convention (its sole emitter in the image was the pi-advisor-flow package; #557 replaced that package with the repo-owned `.sandcastle/.pi/extensions/advisor/` extension, which does not emit the event, so no emitter remains and `blocked` should not surface until one is reintroduced; the official-extension wiring, inherited by the fork, still consumes the convention). Tool-approval and ask-user prompts never surface as `blocked`; they read `idle`/`working`.
- Troubleshooting pointer: the ground-truth note's failure-modes table (GT §7).

## 10. Open items (map fog — decided with the build effort or later tickets)

- **Restore-argv nesting retreat:** the `sh -c` wrapper (§4.2) carries a known retreat path — if the prototype (build phase) shows herdr shell-wraps the argv in a way that breaks nesting, fall back to the minimal direct `docker exec` argv. Decided at build time, not by this spec.
- **ADR-0005:** "broker owns pane-state reporting" + "dual-path session mapping" are architectural and now bound by this spec — the ADR (with the real alternatives, already recorded in §3.1/§4.3) is born at build sign-off per the restore-semantics addendum.
- **Fork-sync story:** tracking upstream `herdr integration install pi` (version-header drift, sync cadence) — §3.6.
- **Concurrent sandboxes:** per-run independence covers v1; broker multiplexing beyond one TUI run stays open.
- **OSC 7501:** whether herdr ever consumes pi's Program Status Protocol — an authoritative state channel needing no fork.
- **herdr version drift:** >0.9.3 report/resume behavior; the re-test script lives in the API research note (§3 matrix, §6.4).
- **Mini-reporter** (post-restore classification): candidate enhancement, deferred — keeps v1 single-writer per tier (§4.6).

## 11. Out of scope

Executing this spec (separate build tickets) · the AFK slice (channel is interactive-only; AFK runs herdr-less) · herdr machine/SSH mode · filing the upstream proposal (post-spec, needs user go-ahead) · socat passthrough (rejected, GT §4.2) · a watchdog · TTY input-injection policing (§6 boundary) · host-side pi fallback (ADR-0002).

## Appendix A: upstream socket-hardening proposal (seed)

Aimed at herdr maintainers; consistent with this design: **the container must never hold raw socket access.** Tone: align with what maintainers already said they want (Discussion #514: "i agree that it would be better to improve it"), respect R-001 (no detection fallbacks), reuse the community's own designs so the ask is small.

> **Working title:** "Authenticated, scoping-preserving reporting for agents outside the host (containers/sandboxes)"
>
> **Context:** the self-reporting API made wrapped/walled agents first-class (0.9.2 #4687), but the only transport is the local unauthenticated socket (#481/#514/#990), so security-conscious setups must either give a sandbox escape-capable socket access or lose agent status entirely; #2473/#699 show the container case is common and unsolved.

**Asks (each independently valuable, ordered by leverage):**

1. **Caller identity on the socket, opt-in policies by default off.** Peer-credential authentication (`SO_PEERCRED` + `SO_PEERPIDFD` on Linux, `getpeereid`/audit token on macOS) with a per-pane API policy (`full|self`) as prototyped in Discussion #514. Evidence: #481, #514, #5025 (protocol 22 has no caller field), #990 (bind-then-chmod race; no peer check).
2. **A scoped report credential for processes outside the host PID tree.** A per-pane report token (injectable via the existing `HERDR_*` env set) authorizing exactly `pane.report_agent`, `pane.report_agent_session`, `pane.report_metadata`, `pane.release_agent` for that pane — sandboxed agents report without holding a socket that can `send_text`/`agent.start`/`server.stop`. Evidence: #514 (jasalt's `--socket-password` PoC, giodamelio's report-only broker), #1545 (Windows analogue).
3. **Name the relay/broker pattern so it can be built correctly.** A documented minimal contract for a host-side report broker (accept scoped reports from a container boundary; re-issue with the broker's own identity), including seq/re-anchoring semantics and cross-boundary resume-argv rules. Evidence: #699, Discussion #514, the add-herdr-support docs.
4. **Make report provenance visible and drops observable.** Surface `source`, `agent_session_*`, and reported-vs-detected origin in `agent list`/`pane get`; stop acking dropped stale-seq reports with `ok`. Evidence: #4732, #668.
5. **Source namespacing for vendor-managed forks.** Registered sub-sources under the reserved prefix (e.g. `herdr:pi.<qualifier>`) so a repo-managed fork reports without impersonating the official source or colliding with its seq stream. Evidence: the "don't start with `herdr:`" doc rule; #58's fake-source acceptance.
6. **(Stretch, R-001-compatible)** #2473's docker-client-argv classification hint, kept strictly a *hint*, paired with ask 2.

**Non-goals:** no raw herdr.sock exposure to containers; no detection fallbacks that peer into process-hiding runtimes (R-001); no new persistent secrets (run-scoped token delivery fits herdr's env-injection pattern).

## 12. Traceability

| Spec section | Source |
|---|---|
| §2 architecture, §3 broker | broker-architecture resolution (#51) + prototype revision (#53 v2/v6) |
| §3.2 bind revision | prototype v2 (`EADDRNOTAVAIL` live) + API §3 (gateway facts) |
| §3.3–§3.5 auth/wire/authorization | #51 clusters 3–5 + arbitration rules (#58) + prototype negatives |
| §3.6 fork sync | #51 + map fog item |
| §4 restore | restore-semantics resolution (#52, all six decisions) + API §1.3–1.7 |
| §5 ladder/handover/recovery | #51 cluster 6 + #58 observed rules + prototype v4–v6 (marker, rebind, ghost rows) |
| §6 security analysis | #51 threat notes + UP §1–§4 + map fog (TTY boundary) |
| §7 observability | #58 rule 6 + prototype fork-debug mechanism |
| §8 acceptance | #52 acceptance bar + #53 prototype scenarios + repo test convention |
| §8.1 blocked e2e + §9 blocked semantics | live run 2026-10-18 (kit @ `f914fe0`, bundles + analysis on #54) + pi-advisor-flow source reading (sole `herdr:blocked` emitter; v9 wiring consumes); #557 removed the emitter with the package |
| Appendix A | UP §5 (proposal skeleton, lifted) |
| ADR-0005 deferral | #52 addendum |
| §14 hand-off | #54 ticket contract (implementation-ticket split) |

## 13. References

Map [#48](https://github.com/MigukNamja/run-pi-in-colima/issues/48) · decisions #49–#53, #58 (resolution comments) · research branches (GT / API / UP) · **prototype evidence:** the per-run bundle analyses posted as comments on #53 (runs v1–v6; the durable record — the bind-mount run artifacts themselves are uncommitted by design) · **blocked-state evidence (this spec):** the 2026-10-18 live runs' bundles + analysis comments on #54 (approval-prompt negative, loop-gate positive) · ADR-0002 · GLOSSARY terms: narrow broker, channel token, degraded-mode ladder, quiescent handover, channel marker, recovery rebind, per-pane agent slot, in-container restore, dual-path session mapping.

## 14. Hand-off — suggested implementation ticket split

The build effort, as `ready-for-agent` tickets born from this spec (map #48 out-of-scope line). Suggested split — each ticket independently testable against §8, dependencies in order:

1. **Broker + fork** (§2, §3): repo-owned fork (endpoint-substitution-only, review gate) + in-process broker (bind/token/allowlist/rewrites/seq/double-strip/ack relay). Offline: sanitizer + token tests, fork review gate. Live: authoritative row incl. `blocked` (§8.1 trigger recipe), negative probes, ADR-0002 posture.
2. **Restore** (§4): argv builder + session-metadata ownership + dual-path mapping + lifecycle rules. Offline: argv-builder tests. Live: herdr-restart restore leg, stopped/removed container, normal-exit release.
3. **Ladder** (§5): fallback tier, three engage signals, channel marker, quiescent handover, recovery rebind, dual releases. Offline: ladder state machine. Live: kill-broker marker + fallback, rebind recovery, handover quiescence.
4. **Observability + docs** (§7, §9): broker audit logging, fork debug log (opt-in), user-facing docs (off switch, sticky rows, `blocked` semantics + limitations, troubleshooting pointer).
5. **Sign-off acts**: ADR-0005 (born at build sign-off, §10) + the upstream proposal filing (Appendix A — user-gated act, separate from the code tickets).

Order 1 → 2 → 3 → 4 → 5; 2 and 3 are parallelizable after 1. §10's open items are decided inside the ticket that owns their section (noted per item).
