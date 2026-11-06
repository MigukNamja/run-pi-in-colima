# Spec: The Chief bridge — the repo's agent universe into firstmate (v1) + timeboxed go/no-go

**Status:** Ratified (`docs/specs/chief-bridge.md`) — v1 built 2026-11-01 (#254; the §3 Plan-B variation was ratified 2026-11-01 on #256). **Amendment A1 ratified 2026-11-02 on #294** (owner instruction to triage): the rpc driver replaces the pty hold as the container's long-lived shape — §14 is decision-complete and is the implementation ticket's contract.
**Scope:** decision-complete design for the bridge spike and its go/no-go protocol. This document changes no code; the implementation child ticket is born only on GO (§8).
**Companions:** [secure-herdr-channel spec](secure-herdr-channel.md) (§3.3 per-run token posture · §5 never-list · Appendix A proposal) · [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) · the wayfinder map for this initiative · [GLOSSARY.md](../../GLOSSARY.md) (terms: Chief, chief proxy, report-class call, rpc driver, universe feed)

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
- **Connectivity addendum (owner, 2026-11-01): the Chief joins the tailnet.** The container ALWAYS joins the owner's tailnet as `pi-tui-capt-<container id>` (the label is fixed — `bin/chief.sh` is the only launch path and hardcodes it; the `pi-tui-` prefix is the owner's namespace choice). The credential is the SAME gate-delivered `TAILSCALE_AUTHKEY` the TUI sandbox uses (ADR-0002: keys come only from the gate): **absent/placeholder key = refused start** (fail-closed, the #219 D3+D5 posture); a **failed runtime join is never fatal** (the tailnet must never block the Chief) and is instead named by the §5 heartbeat's fifth probe. Tailscale SSH runs **always-on** (owner decision; access is governed by the tailnet ACL's ssh rules for the sandbox tag, never by the flag). The tailnet identity is a **second egress path outside the audited proxy** — bounded by tailnet ACLs, not by the allowlist; §6 records exactly what this changes and what it does not. **ACL precondition (unverified by this repo — the runbook makes it true):** this repo ships no tailnet ACL text; "ACL-governed" holds only if the owner's ACL actually grants SSH to `tag:sandbox-agent-tag` for the owner alone and bounds the tag's egress — the runbook includes the exact stanza and a negative check (SSH from a non-owner context must fail). Full rationale: [ADR-0015](../adr/0015-chief-tailnet-identity.md).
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

- **chief container** — `Dockerfile.chief`: firstmate at a **pinned ref** baked at build (no pull at start), **herdr CLI baked in** (measured absent in the gate's containers — the P0 gap), running firstmate with `FM_BACKEND=herdr`; single instance by docker fixed `--name chief`; `FM_HOME` = named volume `chief-home` (disk-record reconciliation across container restarts only pays off if the home survives them). The image also bakes the Tailscale static binaries (sha256-verified, the #219 posture) + the pidfile-guarded `ts-trial` control script + the PID-1 `chief-hold.sh` CMD wrapper: it joins the tailnet as `pi-tui-capt-<container id>` in a **background, non-fatal** subshell (pi starts immediately), runs pi as a child preserving its exit status, and logs the ephemeral node out on SIGTERM/INT and on pi's own exit — immediate node removal instead of the ~30–60 min passive window (ADR-0013's posture; deaths no signal reaches still ride the passive window). *(Amendment A1, §14: the wrapper's payload becomes the rpc driver — pi runs `--mode rpc` under a driver that owns its stdio; the wrapper's PID-1/trap/teardown role is unchanged.)* `TS_DIR` = `/home/chief/.tailscale`, on the `chief-home` volume, so the node identity survives re-creates.
- **chief proxy** — chief.sh-owned host-local process, `127.0.0.1`, ephemeral OS-assigned port at chief start (§10); in-memory scoped token; report-class allowlist with forced refusal + audit on everything else; lifetime = `chief.sh start` … `chief.sh stop` (stop reaps it; a crashed proxy is a `status` heartbeat failure, §5).
- **feed mount** — `.sandcastle/pi-sessions/` mounted **read-only** into the container.
- §3's credential route (`HERDR_*` env through `chief.sh start`) reuses the container-side broker wiring plumb already proven by the shipped `herdr-agent-state` fork.

## 5. Lifecycle (D1)

- `bin/chief.sh start` — the only way the Chief appears. After a crash or colima reboot it **stays down until started**; the upgrade rungs (`on-failure` → `unless-stopped`) are deferred, adopted only as trust accrues. The success line is earned, not printed: after `docker run` the start verifies the container survived a liveness window (`CHIEF_START_LIVENESS_SECS`, default 2s) before auditing ALLOW — a container that dies in the window reads a start **failure** with the container's own log line on stderr (the #307 shape: a 51 ms-dying container never reports as started), the dead container is removed and the proxy reaped (no half-started chief; the next start needs no manual stop). An inspect that gives **no answer** (daemon flake) fails the start but tears nothing down — a possibly-live chief is never destroyed on unconfirmed evidence; `status` is the heartbeat, `stop` clears the way.
- Verbs: `start|stop|status|restart|logs` plus `exec` and `update`; `stop` reaps container + proxy; `restart` re-keys the scoped token; `update` re-pins the firstmate ref in `Dockerfile.chief`, rebuilds, restarts (drift/ownership concerns §10).
- **`stop` is graceful, never `rm -f` first:** `docker stop --time=15` (SIGTERM lets `chief-hold.sh` log the tailnet node out — bounded ≤6s teardown + ≤5s pi kill, both under the 15s backstop; A1, §14: the ≤5s pi kill becomes a ≤5s orderly rpc shutdown — stdin EOF — with the SIGKILL backstop; the arithmetic is unchanged) and only then `docker rm`; a bare SIGKILL would strand the ephemeral node in the ~30–60 min passive window (the ADR-0013 incident shape). `restart` and `update` stop through this same path.
- **`status` is a heartbeat, not an `is_running`:** it probes end to end — (a) container up, (b) proxy alive, (c) a live report-class census call returning within SLA, (d) audit-log last-line freshness, (e) tailnet membership (a bounded `ts-trial joincheck` exec; `BackendState == "Running"` **and** `Self.Online` = joined — an address alone is weak evidence, local daemon state can answer while the node is logged out or unreachable; anything else = failed with the reason named: `NeedsLogin` → not joined, `Running`+offline → control-plane/DERP unreachable, `unknown` → daemon down). `process-alive ≠ channel-alive`: any partial failure reports DEGRADED with the failed probe named, never a bare "up". Probe (e) is what makes the §2 addendum's "always joins" enforceable — an expired key or a control-plane outage leaves the Chief UP-but-off-tailnet, and the heartbeat must say so. Two named transients, not failures to fix: the **join-in-flight window** (first seconds after start — the join is background by design, so the first `status` may honestly read DEGRADED `not joined` before flipping UP) and **unsupervised daemon death** (`tailscaled` runs as a plain child of PID 1 — if it dies nothing restarts it, and probe (e) is the self-reporting surface, not a silent gap).
- **Container restarts are the new liveness surface** — the gate's kill/restart criterion, now against docker lifecycle: kill the container, restart, and the Chief must reconcile from `chief-home` disk records (gate liveness PASS semantics preserved).

## 6. Approvals + audit log (D3)

- Inside the container boundary the per-command approval treadmill disappears (it was a host-residency artifact). The **static allowlist** — in-repo, reviewed, diffable — defines the auto-allowed action classes: **read-only** (universe-feed surfaces, own-crew state, FM_HOME) and **network-list**. Push, ref-update, and host-mount-write classes are **structurally out of reach**: the container holds no push-capable credential and its repo-side mounts are read-only, so a real question can never become an in-container prompt — it becomes a denied, audited attempt (and in v1 the classes simply never arise).
- **The tailnet credential (§2 addendum; ADR-0015).** The container receives the gate's `TAILSCALE_AUTHKEY` via `-e` at `docker run`. It is **not push-capable** — it grants tailnet membership, nothing else — so the no-push-credential bar above is untouched. But the bar's scope must not be oversold: the tailnet identity is a **second egress path that bypasses the audited proxy** — the container's SOCKS5/HTTP endpoint (`127.0.0.1:1055`) reaches tailnet peers the ACL allows with no chief-proxy audit in between. It is bounded by the tailnet ACL (the `tag:sandbox-agent-tag` network/ssh rules), not by the §6 allowlist — recorded here so no reader mistakes unaudited for unbounded. The key's own exposures (argv inside container `ps`, `docker inspect` `Config.Env`) are accepted residuals, the same class as the provider keys already `-e`-injected. The §7 feed read-scope claim below is about what the FEED can read — env-injected credentials are runtime plumbing, never one of the feed's two read surfaces.
- **The audit log** (`.sandcastle/logs/chief-audit.log`, on the `chief-home` volume so it survives restarts; mirrored to container stdout for `chief.sh logs`):
  - one ISO-timestamped JSONL line per action: `{ts, actor, action_class, target, decision: ALLOW|DENY, origin: spawned-crew|observation|self}` — including every proxy refusal and every feed pull;
  - retention: size-capped keep-last-N rotation (1000 lines per segment, previous segment kept);
  - seq allocation is serialized: both writers (`chief.sh` lifecycle + the proxy) mint the next seq and append under the same `.lock` file (`chief-audit.log.lock`, pid-stamped, dead-holder/age-based steal, bounded wait → unlocked append with a warning) — an unlocked second writer would mint duplicate seqs and the heartbeat's audit probe would read spurious `seq discontinuity` DEGRADED (#331);
  - tamper-evidence class, v1: **detection, not prevention** — append-only by the writer, line-sequence continuity checked on read; host root can always rewrite the file (same accepted class as `herdr-broker.log`). Hash-chaining is the named upgrade, not v1.

## 7. The universe feed (v1 shape — chosen here)

Pull-based, read-only, composite; firstmate **pulls** the feed (firstmate-side read at startup and on demand) — the repo never pushes into firstmate's context:

1. **herdr pane census** via the report-class proxy path: every pane the host herdr sees — `tui.sh` broker-attached agents, `afk.sh` headless runs, plain herdr panes, foreign-repo agents — with detection origin surfaced where herdr exposes it (reported vs detected), so crew panes are distinguishable from observations.
2. **`.sandcastle/pi-sessions/` transcript tails** from the read-only mount: per transcript, the last 40 lines or 8 KiB (whichever smaller); only transcripts modified within the last 24 h; 256 KiB total cap per pull; each tail headed by session id + mtime.

The two surfaces assemble into one **universe document**. **Read scope — this section states what the feed may read and nothing more:** the herdr census read surface through the report-class proxy, and `.sandcastle/pi-sessions/*` through its read-only mount; no host main tree, no working checkouts. The feed reads no credential file and no key material: credentials (provider keys, `TAILSCALE_AUTHKEY`) exist in the container only as gate-injected runtime env (§6, sourced from the store's forwards.env), which is not one of the feed's two read surfaces — nothing the feed reads ever carries a secret. That is what makes the allowlist auditable rather than aspirational. Plain herdr panes without transcripts are visible in the census, not in the tails — recorded as a v1 limitation, not a gap.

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
7. **Tailnet identity (ADR-0015):** the node joins as `pi-tui-capt-<container id>`, `status` probe (e) reads UP, and after a graceful `stop` the node leaves the tailnet promptly (not the ~30–60 min passive window); a second start/stop cycle reuses the same authkey without refusal (reusable-key check) and does not collide with a stale node (the short-ID suffix).

## 10. Open items (decided with the build effort)

- **Build integration:** `Dockerfile.chief` via the repo's tpl/golden/imagebuild pipeline vs a standalone docker build — the implementation ticket chooses; pinned-ref hashing happens at build; `chief-home` uid/ownership across rebuilds and firstmate schema drift on `update` are called out now so they cannot be forgotten.
- **Proxy port discipline:** default OS-assigned ephemeral `127.0.0.1` port at chief start — no fixed port, so no collisions with the per-run TUI brokers' allocation story (map #48); the chosen port is recorded in the audit log at startup.
- **Status SLA numbers** (probe timeout, freshness window): set during the spike, recorded in the implementation. Probe (e) reuses the same `CHIEF_STATUS_SLA_MS`; the graceful-stop timeout (`--time=$CHIEF_STOP_TIMEOUT_SECS`, default 15) is sized from the baked bounds — **the arithmetic**: ≤6s teardown + ≤5s pi kill ≈ 11s worst case, ~4s of headroom under 15s; the runbook's measured teardown is the real number, adjust `CHIEF_STOP_TIMEOUT_SECS` if the bound is tight. **What exceeding it means**: `docker stop` SIGKILLs PID 1, the wrapper's teardown never runs, and the ephemeral node lingers in the tailnet until key expiry (the runbook's "leaves promptly after stop" check is exactly what detects this).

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
| §2 connectivity addendum, §4 (tailscale bake), §5 (graceful stop, probe e), §6 (tailnet credential), §9.7 | owner session decisions (2026-11-01: chief-on-tailnet, name `pi-tui-capt-<id>`, SSH always-on); [ADR-0015](../adr/0015-chief-tailnet-identity.md) |
| §8 (timebox, kill criterion) | gate verdict — adopted verbatim as the kill criterion |
| §9 (probes) | the gate's pre-registered-vs-observed probe set, reprised as acceptance |
| §14 (Amendment A1, rpc driver) | #294 — owner instruction to triage (2026-11-02); #290's validated baseline + local behavior matrix; live protocol probes on the pinned pi 1.4.0 (2026-11-02, A1.0 table) |

## 13. References

Gate verdict [#245](https://github.com/MigukNamja/run-pi-in-colima/issues/245#issuecomment-6555834776) · bridge-spike ticket owner decisions (deployment arm · D1–D3 · v1 scope · connectivity, 2026-11-01) · v2 direction [#251](https://github.com/MigukNamja/run-pi-in-colima/issues/251) · initiative map (Chief, v1 observe-relay / v2 adoption research) · [secure-herdr-channel spec](secure-herdr-channel.md) §3.3, §5, Appendix A · [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) · GLOSSARY.md: **Chief**, **chief proxy**, **report-class call**, **rpc driver**, **universe feed** · [#294](https://github.com/MigukNamja/run-pi-in-colima/issues/294) (the rpc-driver amendment ticket).

## 14. Amendment A1 — the rpc driver replaces the pty hold (#294, contract ratified 2026-11-02)

*Ratified as the implementation ticket's contract; the design itself is **validated only by the A1.5 phase-0 smoke** — every claim below is pinned to the A1.0 evidence table, and anything diverging from it in the container is a stop-and-report, not an adaptation.*

#290's minimal hold (fd-guarded stdin + `-d -i -t`) made the container hold; it did not make the Chief **drivable** — an idle TUI with no driver, the pty drained by the json-file log driver, and every interaction paying the alternate-screen scrollback wipe over `docker attach`. A1 swaps the payload: pi runs `pi --mode rpc` (strict JSONL on stdin/stdout, tty-free — verified on the pinned 1.4.0) under a **rpc driver** that owns its stdio. The proxy (host→herdr observation) and the token story are untouched; this amendment is about the command half.

### A1.0 Verified protocol facts (the amendment's load-bearing claims, pinned with evidence)

| Claim | Evidence |
|---|---|
| rpc mode is tty-free and holds on open stdin, no pty | #290 local matrix (pi 1.4.0): `pi --mode rpc` / open stdin / no pty → holds, waits for frames |
| **stdin EOF is the orderly shutdown request**, exit 0 | Live probe on the pinned 1.4.0 (2026-11-02): `get_state` → matching response → `stdin.end()` → exit code 0; pi 1.4.0 rpc.md: "Close the child's stdin to request an orderly shutdown. Pi disposes the active runtime before exiting." |
| Commands carry an optional string `id`; responses repeat it | rpc.md "Correlate commands and responses"; live probe echoed `id:"probe-1"` |
| Sessions stay active in rpc mode absent `--no-session` | Live probe: `get_state` returned the session-file path under `--session-dir` (pi 1.4.0) |
| `RpcClient` is exported by the pinned package | Live probe: `@earendil-works/pi-coding-agent` 1.4.0 package root exports `RpcClient` |
| Dialogs are answerable/cancellable over the protocol | pi 1.4.0 rpc-extension-ui.md: `extension_ui_response` with `cancelled: true` dismisses any dialog (the extension receives `undefined` for select/input/editor, `false` for confirm); the symbol is present in the installed 1.4.0 dist bundle |
| pi's stdout is protocol-only; unstalled reading is mandatory | rpc.md: "Stdout is reserved for protocol records; diagnostics and application logging go to stderr" · "Pi honors stdout backpressure, but a client that stops reading can stall the process" |
| The stop grace is 15s on the supported path | `bin/chief.sh`: `CHIEF_STOP_TIMEOUT_SECS` default 15, `docker stop --time="$CHIEF_STOP_TIMEOUT_SECS"` |

Everything below is written against these facts; anything the implementation finds diverging from them is a stop-and-report, not an adaptation.

### A1.1 Decision — which side drives: an in-container driver; the host gets thin exec clients only

The **rpc driver is chief-image infrastructure** (baked beside `ts-trial` and `chief-hold.sh`), not firstmate logic and not a host-side daemon. It spawns `pi --mode rpc`, owns both of pi's protocol pipes for pi's whole lifetime, and exposes a container-local unix socket for clients. Preferred implementation: pi's exported `RpcClient` (version-locked with the image's pinned pi) over hand-rolled JSONL.

- **Rejected — host-side driver** (chief.sh-owned process piping frames over a persistent exec stream): the exec stream would be pi's only stdin, and stdin EOF is pi's orderly-shutdown request (A1.0) — every driver hiccup or colima interruption would shut the Chief down. An in-container driver decouples client sessions from pi's lifetime: clients connect and disconnect over `docker exec -i` without pi ever seeing an EOF.
- **Rejected — driver-less per-exec pi** (`docker exec -i chief pi --mode rpc` per client, no persistent pi): a fresh pi per session dissolves the always-on Chief entity itself (D1's whole posture) and orphans any in-session crew state.
- **Host surface (new verbs, thin):** `bin/chief.sh rpc` — a raw JSONL pipe through `docker exec -i chief <baked client>` (the general control surface); `bin/chief.sh prompt MSG` — one-shot convenience built on it (send the prompt frame, print the response, stream events until `agent_settled`). No new ports, no new tokens — the exec channel is docker-authenticated; the proxy's token story is untouched.
- **Human shell unchanged:** `chief.sh exec` (`docker exec -it`) keeps working exactly as today — "the pty is retired" below means the container's *main-process* stdio, not a ban on exec ptys.

### A1.2 Decision — transport: frames ride `docker exec -i`; the container's main pty is retired

pi rpc framing is strict JSONL (one LF-terminated object per record); a pty's ONLCR translation, echo, and exclusive attach are structurally wrong for it, and the json-file log driver intercepts main-process stdout besides. `docker run` drops `-i -t`; with them go the `stty rows 40 cols 100` guard, the fd-guard `exec 3<&0`, the `-d -t` zero-size-pty hazard, and `docker attach` as an interaction surface (the alternate-screen scrollback wipe dissolves with it). Container logs become diagnostics-only (pi stderr + driver lines — no escape-code noise).

- **Socket hygiene:** the driver's unix socket lives **container-local** (writable layer, e.g. `/tmp/chief-rpc.sock`), never on the `chief-home` volume, no new network port, no never-list contact; owned 0600 by the chief uid; a stale socket from a previous container is unlinked at driver start.
- **Client attach semantics:** a client that connects mid-stream gets the **live tail only — no replay**; it may issue `get_state` (and `get_messages`) on attach to sync itself. Session history is pi's, not the socket's.
- **Multi-client:** all connected clients receive the event stream; commands are forwarded as-received and correlated by their `id`s (A1.0). Named v1 limitation: two live prompters interleave turns on one agent — a social contract, not an enforced lock; no arbitration is built.

### A1.3 Decision — teardown: the shutdown signal is stdin EOF, sent by the driver; the stop-path shape is unchanged

The rpc command set has no shutdown command — pi's contract is stdin EOF (A1.0), so the **driver sends the shutdown**, and it does so only ever on teardown:

- `docker stop --time=15` SIGTERMs PID 1 (the `chief-hold.sh` wrapper — ADR-0013 posture unchanged). The wrapper's `term` trap now signals the **driver** (its direct child, exactly where pi sat before); the driver closes pi's stdin (orderly shutdown — pi disposes the runtime and exits), waits bounded ≤5s, SIGKILL backstop, and exits with pi's status; the wrapper then runs `ts-trial teardown` (timeout 6) exactly as today and exits with that status. Arithmetic unchanged: ≤5s + ≤6s ≈ 11s worst case under the 15s grace — #290's validated bar (1.4–1.8s measured) is the floor to re-verify.
- **Natural exit:** pi exiting on its own (fatal error, driver-directed exit) ends the driver, and the wrapper falls through to teardown + exit with pi's status — today's shape, unchanged.
- **Accepted residual (pre-existing, named):** the supported stop path is `bin/chief.sh stop` (`--time=15`). A bare human `docker stop chief` rides docker's 10s default and can SIGKILL mid-teardown — the node then lingers in the passive window, the same residual ADR-0013 records for signal-less deaths. Not new in A1; recorded so the 15s arithmetic is never assumed elsewhere.

### A1.4 The driver contract (invariants)

1. **Exactly one stdin owner, forever:** only the driver closes pi's stdin, and only on teardown (A1.3). A client's exec session ending — detach, `kill -9`, half-open socket — must **never** propagate to pi as EOF. This is the invariant the whole driver exists for.
2. **Stdout is always drained, and it stays JSONL-only:** the driver reads pi's stdout for pi's whole lifetime (the backpressure law, A1.0); the driver never writes into pi's stdout pipe, and no wrapper `printf` ever targets pi's pipes. Any non-JSONL byte observed on pi's stdout is a defect (pi's own contract reserves stdout for protocol records), not something to parse around.
3. **Unattended event sink = container logs, never the audit log:** with no client attached, drained events are written to the driver's own stdout (→ `docker logs`, visible via `chief.sh logs`); live clients additionally receive the stream. `chief-audit.log` keeps recording **actions** (lifecycle, proxy, feed) only — pi chatter must never pollute it or the heartbeat's audit-freshness probe (d) reads noise as liveness.
4. **Dialog policy — the D3 posture applied to rpc:** extension-UI dialogs (`confirm`/`select`/`input`/`editor`) **block pi** until answered. The driver is the unattended answerer: a dialog is forwarded to live clients; with no client attached, or unanswered past a driver-side SLA (default 30s, tunable — e.g. a `CHIEF_DIALOG_SLA_MS` env; a request's own declared timeout always wins if shorter), the driver answers `extension_ui_response` with `cancelled: true` (A1.0 frame) and logs the cancellation. **First matching response wins;** late answers are dropped and logged. No interactive prompt can wedge the daemon (the #245 gate's approval-treadmill lesson, restated for rpc). A real question unattended becomes a cancelled, logged attempt — never a hang.
5. **Sessions stay on:** no `--no-session` — the container's `PI_CODING_AGENT_SESSION_DIR` transcripts remain the durable record of what the Chief did (A1.0: rpc mode honors session options). The driver logs liveness, not content.
6. **Liveness is bidirectional — container-running ⇔ (pi alive ∧ driver alive):** the driver is **not** a pi supervisor (no crash-loop restart in-container; supervision rungs stay D1's named ladder, deferred): pi's death ends the driver. Symmetrically, the wrapper treats **driver death as container death** — teardown + exit — so a container that reports running always has a live rpc path. No wedge state exists where the container is up but undrivable and unreported.
7. **Recovery is D1's posture:** driver or pi death = container DOWN = `bin/chief.sh start` again. FM_HOME (`chief-home`) carries the state across, exactly as v1 designed.

### A1.5 Phase 0 — the firstmate-under-rpc smoke is the gate (owner-run; stop-and-report)

**Named risk:** firstmate is TUI-first; pi rpc mode forwards extension dialogs (A1.0) but TUI-only surfaces (`ctx.mode === "tui"` guards) degrade, and firstmate's crew loop under rpc is unvalidated.

**Operator constraint (verified 2026-11-02): the smoke — and every live acceptance criterion in A1.6 — requires host docker/colima, the gate's `.sandcastle/.env`, and host herdr; the AFK sandbox has no docker and no docker socket.** The operator is the owner (or a host-privileged session), exactly the #290 validation pattern. This smoke does not need the driver, a rebuild, or even the chief container: pi 1.4.0 + firstmate + the env are already in the shipped image, and rpc pi is tty-free, so a one-shot exec proves the path. Runbook (Mac, repo root, colima up; the chief container may keep running its TUI — the smoke spawns its own rpc pi inside the container):

```bash
bin/chief.sh start
sleep 10
printf '%s\n' '{"id":"smoke-1","type":"get_state"}' | docker exec -i chief pi --mode rpc
```

Expect one JSONL response line with `"command":"get_state","success":true` — the rpc path is live in-container. Then the real gate — one firstmate action that drives the crew:

```bash
printf '%s\n' '{"id":"smoke-2","type":"prompt","message":"Spawn one crew agent to run `echo crew-smoke-ok` in this repo and report its output back to me. Use your normal crew mechanics."}' | docker exec -i chief pi --mode rpc
```

Read the stream until the run settles. **Pass:** the prompt is accepted, crew-spawn activity appears in the events, the run reaches `agent_settled` without an unanswered dialog wedging the stream. **Fail:** the stream wedges on an `extension_ui_request` (or dies on a TUI-only surface) — capture the last frames. Either way, paste the output to #294.

- **On pass:** the driver build is cleared, and the smoke's passing output is the trigger for the durable-record ADR (the driver decision rides the implementation ticket; it is not pre-recorded here).
- **On fail:** stop — the fallback is #290's shipped pty hold (last-landed validated state); the failure output comes back to #294 for the owner's call.
- **Agent-facing rule (an AFK-run pickup):** if phase-0 evidence is not already on #294, the run's **only** deliverable is this runbook re-posted as a comment + a stop-and-report request for the owner — **never driver code**. The gate's whole point is not building what the smoke kills.

**Executed 2026-11-02 — evidence and verdict on [#294]:** smoke-1 passed; the no-rebuild premise did not survive contact. Smoke-2 voided twice over: (1) the one-liner's instant stdin EOF *is* the orderly shutdown request — it disposed the just-started async prompt (the `turn_end … could not resolve the persisted assistant entry ID` frame is pi's dispose bookkeeping; the run's session file holds zero assistant entries); (2) post-payload-swap (§A1.7) an exec'd rpc pi is a second firstmate session — read-only under the fleet lock, structurally unable to spawn crew. The crew probe rides §A1.7's interim channel against the container's primary pi — where it **passed** (2026-11-02: the worker ran and reported, settled clean; ADR-0018).

### A1.6 Acceptance criteria (the implementation ticket's contract)

All seven criteria are **host-side** (owner-run or a host-privileged session — A1.5's operator constraint); the implementing agent's deliverable is the code + offline tests + this runbook, with acceptance evidence pasted from the host.

1. `bin/chief.sh start` brings the chief up with `pi --mode rpc` (`docker run` without `-i -t`); `status` reads UP; `docker logs` shows rpc/stderr diagnostics only — no TUI bytes.
2. `chief.sh prompt "…"` (or `rpc`) drives pi end to end: prompt accepted → events stream → `agent_settled` → response text returned.
3. The A1.5 smoke passes: one crew spawn exercised under rpc, visible in the herdr census through the proxy.
4. Timed `docker stop` (via `chief.sh stop`) returns inside the 15s grace with teardown evidence — both idle **and mid-prompt** (EOF mid-run resolves orderly or hits the bounded backstop; either stays inside the grace).
5. Unattended-dialog probe: a dialog with no client is cancelled + logged (A1.4.4 shape), and pi continues — not wedged.
6. Two `chief.sh rpc` clients: both receive events; one prompts; responses correlate by `id`.
7. The #290 regression set still passes: tier-2b authenticated dial, audit ALLOW/DENY lines, tailnet join/leave, `status` heartbeat probes.

**Explicitly out of A1's scope (named upgrades, not v1):** a `get_state` rpc-responsiveness probe in the `status` heartbeat (container-running already implies rpc-live via A1.4.6, so the upgrade is evidence-grade, not liveness-critical); command arbitration between concurrent prompters; supervisor rungs for the driver (D1 ladder).

### A1.7 Interim slice — the payload swap before the driver (owner decision on #294, 2026-11-02)

The crew probe is structurally unreachable while the TUI hold is the container's primary pi (the smoke proved it: firstmate's fleet lock makes every exec'd second session read-only), so the owner ratified landing the **payload swap first**, probing the crew against the real container, and building the socket/verb driver only after that probe passes. The interim diverges from the driver end-state on three named points, deliberately:

- **The run flags keep `-i`:** `docker run -d -i` (no `-t`) — the fd-guard `exec 3<&0` stays as the hold mechanism: nobody writes the daemon-held stdin, so pi never sees EOF (A1.0's hold row, tty-free variant). §A1.2's "drops `-i -t`" is the driver shape, where the driver owns pi's stdio.
- **The teardown stays TERM → bounded wait (≤5s) → SIGKILL:** the wrapper does not own pi's stdin write side, so it cannot send the rpc EOF — the EOF-shutdown job belongs to the driver (§A1.3). A1.6 #4 accepts "orderly or bounded backstop" for this interim.
- **The event sink is the json-file log driver:** pi's stdout is protocol JSONL into `docker logs` (drained continuously by dockerd — the backpressure law holds), with rotation pinned (`max-size=10m`, `max-file=3`). §A1.4 invariant 3's driver-side sink formalizes this later.

**The interim drive channel is `docker attach`:** the container's main stdio *is* pi's protocol stream now — `docker attach --sig-proxy=false chief`, paste one JSONL frame, read the stream. **The attach client has no in-band exit in the no-tty shape:** the detach-key escape proxy is installed only for tty containers (docker/cli hijack.go), so the tty detach keys do not exist here and their bytes would ride pi's stdin as garbage frames, and Ctrl-C is caught by the client itself (the CLI maps SIGINT/SIGTERM to context cancellation; observed inert on the owner's host). The exit is process-level: **kill the attach client** — `Ctrl-Z` then `kill %%`, `Ctrl-\` (SIGQUIT), or `pkill -f 'docker attach.*chief'` from another pane. A killed client is a **disconnect, not a stdin EOF** (`-d -i` sets StdinOpen without StdinOnce, so the container's stdin stays open across attach sessions — the property the whole hold rests on), and pi holds. **Ctrl-D is forbidden**: it is an in-band stdin EOF — pi's A1.0 orderly-shutdown request — and stops the Chief. If a killed client ever *does* take the container down, the heartbeat catches it: stop-and-report, not adaptation. The §A1.5 exec one-liner is void post-swap twice over (instant-EOF abort; second-session lock) and stands as the pre-swap phase-0 evidence on #294.

**Executed 2026-11-02 — the crew probe passed through this channel** (evidence on [#294]): under the chief-executable herdr bake, the primary pi accepted the probe frame, firstmate dispatched the queued task, the worker ran and reported (backlog `[x]`, `data/crew-smoke-echo/report.md`), and the run settled clean — `agent_settled,"aborted":false`, no unanswered dialog. The gate is cleared; the driver build (§A1.2–A1.4) is unblocked (ADR-0018) — and built: §A1.8.

### A1.8 Driver slice — the §A1.2–A1.4 end-state implemented (issue #294, 2026-11-02)

The driver is `bin/lib/chief-rpc-driver.mjs`, baked into the image as `/usr/local/bin/chief-rpc-driver` and launched by `chief-hold.sh` as its direct child (exactly where pi sat — the wrapper's TERM trap, bounded wait, and SIGKILL backstop are unchanged; the driver's own teardown bound is 3.5s + a 300ms exit-flush window, a full second of margin under the wrapper's spec-pinned ≤5s so the wrapper's KILL backstop never races the driver's orderly path). **The interim §A1.7 shape is retired with this slice:** `docker run` drops `-i` (the driver owns pi's stdio via pipes — §A1.2), the fd-guard `exec 3<&0` is gone, and `docker attach` is no longer a drive channel. §A1.7 above stands as the interim history; the A1.6 acceptance criteria now run against the driver.

**The driver is a transparent JSONL multiplexer, not pi's `RpcClient`** — ADR-0019 records why (1.4.0's `RpcClient.stop()` is SIGTERM→SIGKILL rather than the A1.3 stdin-EOF contract; its send/handleLine are private; its typed methods cannot forward arbitrary frames as-received). One unix socket (`/tmp/chief-rpc.sock`, 0600, stale-unlinked at boot, `CHIEF_RPC_SOCKET` overridable), N clients, every pi stdout record broadcast verbatim to all clients and to the driver's stdout (the §A1.4.3 unattended sink — `docker logs`, backpressure-held with a bounded spill and drop logging). Client frames are parse-checked and forwarded to pi as-received (A1.4.2 LF-only framing, CRLF stripped, U+2028-safe — `readline` would split on U+2028/U+0085 inside strings and corrupt records). **A client's death is a socket close, never pi's EOF** (§A1.4.1 — the invariant the driver exists for); the only stdin writer is the driver, and only teardown closes it (§A1.3: TERM → `stdin.end()` → ≤3.5s bounded wait → SIGKILL → exit with pi's status; pi's own death ends the driver — §A1.4.6, no wedge state, recovery is D1's `bin/chief.sh start`).

**Dialog policy as implemented** (the reading ratified on #294): `extension_ui_request` frames for the four blocking methods are tracked; with **zero clients attached the dialog is cancelled immediately** (the daemon's unattended posture — a real question unattended is a cancelled, logged attempt, never a hold); with clients attached, a driver-side SLA (`CHIEF_DIALOG_SLA_MS`, default 30000) cancels unanswered dialogs; a request's own declared timeout wins when shorter. The cancel is a real `extension_ui_response` with `cancelled: true` on pi's stdin, logged with the reason. **First matching response wins** — a client's answer is forwarded as-received and the dialog retires; late, duplicate, or unknown-id responses are dropped and logged, never bypassed around the policy to pi.

**Client surface (§A1.2's verbs, shipped as `chief.sh` subcommands):** `bin/chief.sh rpc` — a raw pipe to the socket via `docker exec` (frames in, records out; printf one-liners and scriptable mux clients); `bin/chief.sh prompt "MSG"` — one-shot: the prompt frame goes out, records stream to stdout, and on the run's `agent_settled` the driver's `get_last_assistant_text` reply prints as a `--- chief reply ---` block (disposition `handled` short-circuits — no run started, no reply fetch; rejection exits 1; `CHIEF_PROMPT_TIMEOUT_MS` default 600000 exits 2 leaving the run unattended). Concurrent-prompter correlation is out of scope per §A1.6 — one prompter at a time is the prompt verb's contract.

**Build wiring:** the driver COPY carries a content-pinned `CHIEF_RPC_DRIVER_SHA256` ARG verified at build (`sha256sum -c`) — the image-freshness hash reads the Dockerfile, so the pin is what busts the cache on any driver edit, and a drifted pin fails the build rather than baking stale bytes. Offline suite: `test/chiefdriver.test.mjs` (framing, mux + id correlation, client-death-≠-pi-EOF, the full dialog matrix, TERM-teardown with EOF observation + exit-status propagation + SIGKILL backstop, parse defense, unattended sink, verb end-to-end against a scripted fake pi). A1.6's seven live criteria stay owner-run (A1.5's operator constraint — no docker in the sandbox); the runbook lives on [#294].
