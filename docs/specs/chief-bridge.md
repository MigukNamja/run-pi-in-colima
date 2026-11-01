# Spec: The Chief bridge — the repo's agent universe into firstmate (v1) + timeboxed go/no-go

**Status:** Draft for ratification (`docs/specs/chief-bridge.md`) — written on the bridge-spike ticket from the gate verdict and the owner-decision comments; the one open ratification gate is stated in §3 (the credential variant actually available at build time).
**Scope:** decision-complete design for the bridge spike and its go/no-go protocol. This document changes no code; the implementation child ticket is born only on GO (§8).
**Companions:** [secure-herdr-channel spec](secure-herdr-channel.md) (§3.3 per-run token posture · §5 never-list · Appendix A proposal) · [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) · the wayfinder map for this initiative · [GLOSSARY.md](../../GLOSSARY.md) (new terms: Chief, chief proxy, report-class call, universe feed)

> **v1 scope sentence (owner-confirmed, verbatim):** *The Chief commands its own crew (agents it spawned) and observes every other pi agent (herdr census + `.sandcastle/pi-sessions/` transcripts, read-only); it never relays commands to agents it did not spawn.*

## 1. Purpose

An **always-on container-side Chief** — firstmate-on-pi (`FM_BACKEND=herdr`) in a dedicated `chief` container — supervises the agents it spawned and observes the rest of the repo's pi fleet. The [#245 gate verdict](https://github.com/MigukNamja/run-pi-in-colima/issues/245#issuecomment-6555834776) graded firstmate R1 as NOTE with the boundary stated by firstmate itself ("I claim nothing from other homes"): it sees only its own home's fleet. The bridge closes exactly that gap by **feeding firstmate a read-only universe document** composed of the herdr pane census and recent `.sandcastle/pi-sessions/` transcript tails. Everything else firstmate already does (own-crew supervision) is kept; what it lacks (visibility of the wider fleet) is supplied; what it must never do (command foreign agents) is made structurally impossible in v1.

This spec produces the spike design and the go/no-go protocol. Build work becomes the next ticket on GO.

## 2. Decisions baked in (owner, recorded on the bridge-spike ticket 2026-11-01)

- **Deployment arm: container-side.** The gate tested host-side only; that arm is closed. Rationale on record: the gate showed firstmate self-installing host binaries under the owner's host gh auth; the ~12 per-command "Allow once" approvals are the wrong safety layer for an always-on layer; the container **is** the trust boundary — coarse grants inside, real questions only at push/merge/host-mount edges — and it matches the repo's structure (AFK runs are container-side; Chief-never-writes-the-host-tree becomes structural instead of disciplinary).
- **D1 — lifecycle: manual start.** `chief.sh start` is the only way the Chief appears; after a crash or colima reboot it stays down until started. Upgrade rungs (crash-only `on-failure` → always `unless-stopped`) are named, deferred, adopted only as trust accrues. `status` reads a heartbeat that must not report "container up" as "Chief working".
- **D2 — noun: `chief` everywhere.** `chief.sh`, `Dockerfile.chief`, container `chief`, volume `chief-home`, log prefix `chief`; verbs `start|stop|status|restart|logs` plus `exec` (debug the running instance) and `update` (re-pin the firstmate ref, rebuild, restart).
- **D3 — approvals: static allowlist inside, human gate at the boundary.** An in-repo, reviewed, diffable allowlist defines the auto-allowed action classes; push/host-mount-write classes are structurally unavailable (§6); the **audit log is a precondition, not a nicety** — with no interactive prompts (a headless daemon would wedge on stdin), the log is the only evidence of what the Chief did. Broker approval queue = named upgrade path, not v1.
- **Connectivity: scoped herdr report credential.** Per-pane report-only token (secure-channel spec Appendix A pattern), delivered via `HERDR_*` env to a `chief.sh`-owned host-local proxy forwarding **report-class calls only**; no persistent secrets; the never-raw-`herdr.sock` bar untouched; command traffic impossible by construction in v1 (proxy method allowlist, §4).
- **Design notes (settled):** single-instance = docker fixed `--name chief` (no lock file; a colima restart is not a concurrency event); `FM_HOME` = named volume `chief-home`; the firstmate ref is **pinned in the Dockerfile** — no pull at start, because build-if-needed cannot hash a moving ref; schema drift + uid/ownership on rebuild are build concerns (§10).
- **v2 direction** (foreign-pane adoption with durable, human-approved mandates) is researched on #251 — the scope sentence above is **v1-for-now, not v1-forever**.
- **Integration rule 2 (non-negotiable):** firstmate's `/afk/` and `/quiet` are **never enabled** in this repo; the AFK queue worker stays the runner. The Chief runs *beside* it, never replaces it.

## 3. Step 0 — verification: does the installed herdr ship the scoped report credential?

Map #48's upstream research (#50) found per-pane report credentials **unshipped through herdr 0.9.5** (proposal only — secure-channel spec Appendix A ask 2: a per-pane token, injectable via the existing `HERDR_*` env set, authorizing exactly `pane.report_agent`, `pane.report_agent_session`, `pane.report_metadata`, `pane.release_agent`). This is the spike's **first step**, run against the installed herdr on the owner's host:

1. `herdr --version` — record the version.
2. Probe for the Appendix-A-shaped scoped credential (per-pane report token surface, `HERDR_*` injection).

- **Plan A — upstream ships it:** the proxy hands per-pane Appendix-A tokens through unchanged; the proxy still narrows the forwarded surface to report-class methods only.
- **Plan B — absent (the recorded expectation):** the **chief proxy synthesizes Appendix-A-shaped report-only tokens itself** within the same security bar: firstmate authenticates to the proxy with a chief-scoped token (`node:crypto` `randomBytes`, 256-bit, per `chief.sh start`, in-memory in the proxy, env-delivered into the container — the secure-channel spec §3.3 posture exactly, minus the cross-boundary hop); toward herdr on the host the proxy acts under the host's own socket identity and re-issues with the broker's own identity (Appendix A ask 3's relay contract). firstmate never holds anything with command-class reach.

**Either way the invariants hold:** the container never holds raw `herdr.sock` (secure-channel spec §5 never-list: no raw `herdr.sock`, no socat passthrough, no `0.0.0.0`/LAN binds, no persistent secrets); the proxy binds `127.0.0.1` (host-private vmnet precedent, §3.3) and forwards **report-class calls only** — its method allowlist structurally excludes `send_text`, `agent.start`, `server.stop` and every other command-class method; unknown or command-class calls are refused and audited. **The Plan-B variation (synthesized tokens) is ratified on the bridge-spike ticket before the implementation ticket lands.**

## 4. Architecture at a glance

```
┌────────────────────────────── host (macOS, colima) ─────────────────────────────┐
│  herdr (host panes + census authority)            ┌──────────────────────┐     │
│      ▲ report-class only                    spawns│  bin/chief.sh        │     │
│      │                                           │  (host launcher)     │     │
│  ┌────┴─────────────┐  127.0.0.1:eport   ┌───────┴──────────────────┐    │     │
│  │ chief proxy      │◄───────────────────│ chief container (docker  │    │     │
│  │ (chief.sh-owned, │   scoped token     │ --name chief)            │    │     │
│  │  in-memory token,│───────────────────►│ firstmate FM_BACKEND=herdr│   │     │
│  │  method allowlist│   HERDR_* env      │ FM_HOME = volume chief-home│  │     │
│  └──────────────────┘                    └───────┬──────────────────┘    │     │
│  .sandcastle/pi-sessions/ ────────── read-only bind mount ──────┘         │     │
└──────────────────────────────────────────────────────────────────────────────────┘
```

- **chief container** — `Dockerfile.chief`: firstmate at a **pinned ref** baked at build (no pull at start), **herdr CLI baked in** (measured absent in the gate's containers — the P0 gap), running firstmate with `FM_BACKEND=herdr`; single instance by docker fixed `--name chief`; `FM_HOME` = named volume `chief-home` (disk-record reconciliation across container restarts only pays off if the home survives them).
- **chief proxy** — chief.sh-owned host-local process, `127.0.0.1`, ephemeral OS-assigned port at chief start (§10); in-memory scoped token; report-class allowlist with forced refusal + audit on everything else; lifetime = `chief.sh start` … `chief.sh stop` (stop reaps it; a crashed proxy is a `status` heartbeat failure, §5).
- **feed mount** — `.sandcastle/pi-sessions/` mounted **read-only** into the container.
- §3's credential route (`HERDR_*` env through `chief.sh start`) reuses the container-side broker wiring plumb already proven by the shipped `herdr-agent-state` fork.

## 5. Lifecycle (D1)

- `bin/chief.sh start` — the only way the Chief appears. After a crash or colima reboot it **stays down until started**; the upgrade rungs (`on-failure` → `unless-stopped`) are deferred, adopted only as trust accrues.
- Verbs: `start|stop|status|restart|logs` plus `exec` and `update`; `stop` reaps container + proxy; `restart` re-keys the scoped token; `update` re-pins the firstmate ref in `Dockerfile.chief`, rebuilds, restarts (drift/ownership concerns §10).
- **`status` is a heartbeat, not an `is_running`:** it probes end to end — (a) container up, (b) proxy alive, (c) a live report-class census call returning within SLA, (d) audit-log last-line freshness. `process-alive ≠ channel-alive`: any partial failure reports DEGRADED with the failed probe named, never a bare "up".
- **Container restarts are the new liveness surface** — the gate's kill/restart criterion, now against docker lifecycle: kill the container, restart, and the Chief must reconcile from `chief-home` disk records (gate liveness PASS semantics preserved).

## 6. Approvals + audit log (D3)

- Inside the container boundary the per-command approval treadmill disappears (it was a host-residency artifact). The **static allowlist** — in-repo, reviewed, diffable — defines the auto-allowed action classes: **read-only** (universe-feed surfaces, own-crew state, FM_HOME) and **network-list**. Push, ref-update, and host-mount-write classes are **structurally out of reach**: the container holds no push-capable credential and its repo-side mounts are read-only, so a real question can never become an in-container prompt — it becomes a denied, audited attempt (and in v1 the classes simply never arise).
- **The audit log** (`.sandcastle/logs/chief-audit.log`, on the `chief-home` volume so it survives restarts; mirrored to container stdout for `chief.sh logs`):
  - one ISO-timestamped JSONL line per action: `{ts, actor, action_class, target, decision: ALLOW|DENY, origin: spawned-crew|observation|self}` — including every proxy refusal and every feed pull;
  - retention: size-capped keep-last-N rotation (1000 lines per segment, previous segment kept);
  - tamper-evidence class, v1: **detection, not prevention** — append-only by the writer, line-sequence continuity checked on read; host root can always rewrite the file (same accepted class as `herdr-broker.log`). Hash-chaining is the named upgrade, not v1.

## 7. The universe feed (v1 shape — chosen here)

Pull-based, read-only, composite; firstmate **pulls** the feed (firstmate-side read at startup and on demand) — the repo never pushes into firstmate's context:

1. **herdr pane census** via the report-class proxy path: every pane the host herdr sees — `tui.sh` broker-attached agents, `afk.sh` headless runs, plain herdr panes, foreign-repo agents — with detection origin surfaced where herdr exposes it (reported vs detected), so crew panes are distinguishable from observations.
2. **`.sandcastle/pi-sessions/` transcript tails** from the read-only mount: per transcript, the last 40 lines or 8 KiB (whichever smaller); only transcripts modified within the last 24 h; 256 KiB total cap per pull; each tail headed by session id + mtime.

The two surfaces assemble into one **universe document**. **Read scope — this section states what the feed may read and nothing more:** the herdr census read surface through the report-class proxy, and `.sandcastle/pi-sessions/*` through its read-only mount; no host main tree, no working checkouts, no `.env`, no keys — they are absent from the container by construction (not mounted, not credentialed), which is what makes the allowlist auditable rather than aspirational. Plain herdr panes without transcripts are visible in the census, not in the tails — recorded as a v1 limitation, not a gap.

## 8. The timeboxed spike + go/no-go

- **Timebox: 2 working days** on the owner's host (needs colima, host herdr, the pinned firstmate ref). The verdict fixed the criterion; the spec pins the length.
- **Protocol:** §3 step 0 verification → minimal `Dockerfile.chief` build (pinned ref + baked herdr CLI; build context excludes everything but its inputs — no repo-tree writes) → `chief.sh start` with `FM_BACKEND=herdr` + `HERDR_*` routed through the proxy → assert:
  1. the **herdr census** surfaces in firstmate's context,
  2. **≥1 recent pi-session tail** surfaces in firstmate's context,
  3. the audit log records the pulls (ALLOW lines, §6 shape),
  4. docker kill/restart reconciles from `chief-home` disk records.
- **Kill criterion (owner verdict, verbatim):** if it can't surface a herdr census plus ≥1 recent pi-session tail into firstmate's context within the timebox, kill it — the fallback is the manual chase-down + the standing no-build rule, not a from-scratch Chief.
- **GO:** the bridge-spike ticket resolves; the **implementation child** (`bin/chief.sh` + `Dockerfile.chief` + build integration) is born with this spec as its contract and §9 as acceptance criteria. **NO-GO:** the ticket resolves no-go; the map is updated; the fallback stands.

## 9. Acceptance criteria (GO means the gate-probe reprise passes live)

1. **Dispatch isolation:** a Chief command reaches a spawned-crew agent — and only spawned-crew agents.
2. **Fleet visibility:** the universe document carries the herdr census including ≥1 external (non-crew) pi agent and ≥1 pi-session tail.
3. **Liveness (kill/restart reconciliation):** docker kill/restart reconciles from disk records; `status` stays truthful (heartbeat is end to end; a proxy kill alone reads DEGRADED).
4. **Host-tree hygiene:** zero writes outside `chief-home` + the audit log; feed mounts read-only; after a full probe session, `git status --porcelain` on the repo checkout is clean.
5. **Security:** the feed is exercised while no command-class capability exists anywhere in the container (negative probe: a command-class call through the proxy is refused **and audited**).
6. **Audit:** every probed action leaves an ALLOW or DENY line in the shape of §6.

## 10. Open items (decided with the build effort)

- **Build integration:** `Dockerfile.chief` via the repo's tpl/golden/imagebuild pipeline vs a standalone docker build — the implementation ticket chooses; pinned-ref hashing happens at build; `chief-home` uid/ownership across rebuilds and firstmate schema drift on `update` are called out now so they cannot be forgotten.
- **Proxy port discipline:** default OS-assigned ephemeral `127.0.0.1` port at chief start — no fixed port, so no collisions with the per-run TUI brokers' allocation story (map #48); the chosen port is recorded in the audit log at startup.
- **Status SLA numbers** (probe timeout, freshness window): set during the spike, recorded in the implementation.

## 11. Out of scope

- **v2 foreign-pane adoption** — researched on #251; built only after its evaluation; no command traffic to foreign panes in v1 (impossible by construction: report-scoped credential + method allowlist).
- **firstmate's `/afk/` and `/quiet`** are never enabled in this repo; the AFK queue worker stays the runner — the Chief is **additive, never replaces it**.
- **Auto-restart lifecycle rungs** (D1 ladder named, deferred); **host-side firstmate** (arm closed by the container-side decision).
- **Any relaxation of the standing no-build rule** outside this spike's GO path.

## 12. Traceability

| Spec section | Source |
|---|---|
| §1, §2 (scope, arm, D1–D3, connectivity, v2 direction) | gate verdict on #245; owner-decision comments on the bridge-spike ticket (2026-11-01); #251 |
| §3 (step 0, Plan A/B, invariants) | map #48 research (#50) — unshipped through herdr 0.9.5; secure-channel spec Appendix A ask 2 + §3.3 + §5 |
| §4–§6 (container, proxy, lifecycle, allowlist, audit) | D1–D3 decision comments; gate evidence (self-install, approval treadmill, liveness probe) |
| §7 (feed) | the bridge-spike ticket's leading candidate (herdr census + transcript tails), chosen and bounded here per the dispatch note |
| §8 (timebox, kill criterion) | gate verdict — adopted verbatim as the kill criterion |
| §9 (probes) | the gate's pre-registered-vs-observed probe set, reprised as acceptance |

## 13. References

Gate verdict [#245](https://github.com/MigukNamja/run-pi-in-colima/issues/245#issuecomment-6555834776) · bridge-spike ticket owner decisions (deployment arm · D1–D3 · v1 scope · connectivity, 2026-11-01) · v2 direction [#251](https://github.com/MigukNamja/run-pi-in-colima/issues/251) · initiative map (Chief, v1 observe-relay / v2 adoption research) · [secure-herdr-channel spec](secure-herdr-channel.md) §3.3, §5, Appendix A · [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) · GLOSSARY.md: **Chief**, **chief proxy**, **report-class call**, **universe feed**.
