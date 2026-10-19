# ADR-0005: Broker owns pane-state reporting (narrow broker; dual-path session mapping)

**Status:** Accepted · 2026-10-19 · secure two-way Herdr channel map #48, decision/grilling/prototype tickets #52/#51/#53, build tickets #65–#68 · spec: [docs/specs/secure-herdr-channel.md](../specs/secure-herdr-channel.md) (ratified @ `e948e62`) · born at build sign-off per the restore-semantics addendum (#52; spec §10 deferral, §14 act 5)

## Context

The secure two-way Herdr channel build replaced herdr's screen-scrape classification of the sandboxed pi with real, authenticated state reporting. Two commitments made during the decision phase proved architectural — they shape every later ticket and cannot be revisited locally without re-litigating the spec:

1. Container→herdr reports must pass through an authenticated **narrow broker** in the TUI wrapper — never raw `herdr.sock` in the container.
2. A sandbox session file has two equally valid names (host-side and in-container), and **session/resume metadata is sole broker ownership** — the **dual-path session mapping**.

The ratified spec (§10, "ADR-0005" open item) deferred this record to build sign-off; the build is now complete (#65 broker+fork, #66 restore, #67 ladder, #68 observability+docs), each ticket's offline suite green (`npm test` → 224/224 at this commit) and its live Colima runbook handed over for human execution. This ADR is the sign-off record it was deferred for.

**Verification status at sign-off.** Offline: green (224/224). **Live Colima acceptance: handed over, not yet recorded as run.** Each of #65–#68 ends with a live runbook addressed to the human and awaiting a paste-back; no run results are recorded in those threads, so the spec §8 live checklist remains outstanding and nothing here should be read as live-verified through the built path. The project's live proof to date is the *prototype* run (`prototype/broker-channel` @ `f914fe0`, bundles on #53/#54) — the built code was derived from it, but the built code has not itself been re-run live. This does not weaken the decision (which rests on the prototype's live proof plus the shipped code's offline suite), but it is stated so the record is not read as more than it is.

## Decision

**1. The broker owns pane-state reporting.** All container→herdr reports flow through the narrow broker — an in-process `net.Server` owned by `tui.mts`, the same host process that runs the session (§3.1). The container never holds a herdr socket credential: macOS unix sockets do not traverse virtiofs (colima#997) and no bind mount is attempted. Enforcement surface (§3.5): a two-method allowlist (`pane.report_agent`, `pane.release_agent`); forced rewrite of `pane`/`source`/`agent` regardless of frame contents; forward-time `seq` rewrite onto the broker's own per-source monotonic stream (the fork's `Date.now()*1000` seqs would otherwise permanently dominate the shared seq gate); and a double strip of session/resume metadata — fork-side and broker-side — so a container process cannot forge another source, cross panes, or smuggle resume state.

Alternatives argued and rejected, with their real trade-offs:

- **Standalone child process** (§3.1) — supervision + token handshake + reaping buys crash isolation the crash posture does not need.
- **Standalone daemon** (§3.1) — a herdr-authority holder living outside the TUI lifecycle widens the very surface this architecture narrows; per-run token rotation forces a re-handshake every run anyway.
- **Custom repo protocol / HTTP** (§3.4) — bigger fork diff, a second wire dialect, heavier framing for fire-and-forget reports; zero security gain over herdr-frame passthrough.
- **socat passthrough of herdr.sock** (§3.4/§6) — exposes the unauthenticated socket; the exact GT §4.2/§7 violation the broker exists to prevent.
- **Bind-address revision, recorded not silent** (§3.2): the grilling (#51) specified binding the discovered vmnet gateway address; live-proven impossible (the gateway address has no host-side interface — `EADDRNOTAVAIL`), so the broker binds `127.0.0.1` on an ephemeral port and the container dials colima's pinned gateway (`192.168.5.2:<port>`), which gvproxy NATs to host loopback. Strictly *narrower* than the original text — the listener is invisible beyond the host itself — so the revision satisfies #51's intent (no LAN exposure) by a stricter means. #51's original wording stands as the audit trail.

**2. Dual-path session mapping, broker-owned metadata.** `agent_session_path` carries the **host-side** path (herdr's staleness/metadata checks run on the host); the resume argv's `--session` argument carries the **in-container** path (fixed by the scaffold: `/home/agent/workspace/.sandcastle/pi-sessions/<id>.jsonl`). One prefix rewrite asserts the mapping at broker startup; it degrades with a log line if the invariant does not hold (§4.4). Ownership rationale (§4.3): the broker natively owns the container name (it runs in the process that created the session), the host repo path, and the session-dir mapping — so it constructs and reports both `resume_argv` and `agent_session` metadata. Resume precedence rides the authority-holding source, and the broker is the expected holder — which is precisely what constrains the fork to state-only reporting (the double strip in decision 1 is then structural, not defensive).

## Scope boundary (standing, §6)

The broker narrows the *herdr* surface; it does not and cannot police the container's own TTY — a compromised container can still inject input into its own pi session. Input injection stays possible and out of scope; stated so the security claim is precise. Equally standing: never raw `herdr.sock` in the container, never socat passthrough, never `0.0.0.0`/LAN binds, never persistent secrets (the channel token is per-run, env-delivered, ADR-0002 posture).

## Consequences

- herdr sees one authenticated reporting client per TUI run. A compromised container can only send lifecycle frames for its own pane — the broker's rewrites make identity forgery, cross-pane reports, and metadata smuggling structurally impossible. This is the structural *local* mitigation for herdr.sock's missing authentication; the structural *fix* is the upstream proposal (spec Appendix A). That filing is a deferred user act — tracked as #69, closed 2026-10-19 without filing ("may resurrect this later") — and its state does not affect this decision.
- Token rotation is structural, not procedural: every TUI start re-keys (256-bit per-run token, §3.3); a herdr restart kills the TUI and all pane processes, so the next run is fresh. Nothing persists.
- The fork bakes the broker addr:port at load and never re-reads it — therefore a recovered broker must rebind the exact port (recovery rebind, #67; GLOSSARY). Any future change to fork addressing re-opens this.
- Observability concentrates at the broker: source identity is invisible in `agent list` (GT rule 6), so broker-side logging is the audit trail — every forward, rejection, and tier transition (§7, #68) — with the channel marker as the both-sides health surface and the fork's opt-in debug log inside the container.
- Future reporting features extend the broker's owned surface rather than adding reporting paths — e.g. the deferred post-restore mini-reporter (§4.6/§10) remains a candidate enhancement precisely to keep v1 to a single reporting source per tier.
- GLOSSARY consistency: the ADR's vocabulary — *narrow broker*, *dual-path session mapping*, *channel token*, *in-container restore*, *restore argv*, *channel marker*, *recovery rebind*, *per-pane agent slot* — is already canonical in `GLOSSARY.md`; nothing genuinely new is coined here.
