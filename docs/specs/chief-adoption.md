# Spec: Chief v2 — adoption: mandate-gated command authority over foreign pi agents

**Status:** Ratified (`docs/specs/chief-adoption.md`) — decisions binding as written on [#312](https://github.com/MigukNamja/run-pi-in-colima/issues/312) (sourced from [#251](https://github.com/MigukNamja/run-pi-in-colima/issues/251), owner-ratified 2026-11-02); v2 built 2026-11-02. Two generalizations were owner-ratified in session before implementation (§10) — they are recorded here as binding with the same force; anything further deviating is an owner-ratified edit to #312 **before** implementation proceeds.
**Scope:** decision-complete design for Chief v2 adoption and the implementation contract. v1 (observe-relay) is unchanged and stands; this spec amends the v1 scope sentence in exactly one direction.
**Companions:** [chief-bridge spec](chief-bridge.md) (v1, ratified — §14/A1 rpc driver) · [secure-herdr-channel spec](secure-herdr-channel.md) (§3.5 allowlist template · §A1.4 dialog policy) · [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) (env posture) · [ADR-0015](../adr/0015-chief-tailnet-identity.md) (chief-home) · [ADR-0018](../adr/0018-chief-primary-pi-runs-rpc.md) · [ADR-0019](../adr/0019-chief-rpc-driver-is-a-mux.md) · [#252](https://github.com/MigukNamja/run-pi-in-colima/issues/252) (map, closed with the v1 gate reprise passing live) · GLOSSARY.md: **Chief**, **chief proxy**, **adoption mandate**, **mandate ledger**, **class-a reconciliation**, **class-b fresh adoption**

> **Amended scope sentence (v2, one-directional):** *The Chief commands its own crew (agents it spawned), observes every other pi agent read-only (unchanged v1 posture), and — only with a recorded, human-approved adoption — commands agents it did not spawn.* v1's "never relays commands to agents it did not spawn" becomes "never **without a recorded, human-approved adoption**" (#251). Observation rights are untouched.

## 1. Purpose

v1 (built #254, amended #294) made foreign-pane command traffic structurally impossible: report-scoped credential, proxy method allowlist, container holds no `herdr.sock`. v2 dissolves that boundary in one direction only — **adoption**: the Chief may treat pi agents in foreign herdr panes (human-started panes, foreign repos) as supervised crew, including agents started directly by the human. The motivating cases are the Chief's own lifecycle: *the chief crashing, the chief restarting, maybe I forget to start the chief* — after any of them, v2 re-establishes the complete picture and re-arms command authority from disk records, with the honesty constraint stated: **foreign agents run unsupervised whenever the Chief is down**; v2's promise is a complete picture and re-established authority on return, not zero unsupervised windows.

The architecture in one sentence: **the host-side chief proxy becomes the single command broker.** v1 already runs a token-authenticated chief↔proxy channel and a host-side proxy owning all herdr contact; v2 extends the proxy's allowed surface from read+report to *mandate-checked commands*, while the container never gains raw `herdr.sock` access (unchanged v1 invariant). The container-side agent brain (firstmate) is pinned externally — the repo-side build is the infrastructure: mandate store + reconcile engine, the class-b gate, the mandate-checked command channel with proxy split custody, census upgrades, and backfill. Everything a Chief-side agent needs rides the proxy protocol (`chief.mandate.*`, `chief.cmd.*`, the feed's mandate section); firstmate converges onto it without a repo-side pin bump being required for correctness of the gate — the gate holds whether or not the container ever asks.

## 2. Adoption mandates — durable per-agent authority

A mandate is the durable certificate that says "the Chief may command this pane's pi agent." It lives on the `chief-home` volume as `mandates/<mandate_id>.json`, **append-only** — status flips, never deletes; no new volume, no new secret. The **proxy holds its own attested copy** (§5.2 custody): the Chief-side store is the Chief's working copy; the proxy's append-only ledger is the gate.

| field | verification source of truth |
| --- | --- |
| `mandate_id` (uuid) | Chief-generated |
| `pane_anchor{workspace,tab,pane}` | herdr preserves workspace/tab/pane/label ids across a server stop/restart — ids alone are **not** identity (a pane can outlive its agent) |
| `agent_session_path` (canonicalized, §2.2) | **the deep identity — the load-bearing leg.** The canonicalized pi session path is what makes "the same agent" checkable across Chief downtime; pane ids are reusable, session paths are not |
| `liveness_anchor` | pid **and** process-start discriminator (§2.3) — PID alone is insufficient: reuse across host/herdr restarts aliases |
| `transcript_offset` + `prefix_digest` | the adopted session file's tail at grant time — detects human interaction during Chief downtime (§3) |
| `crew_name` | display name the Chief uses |
| `scope` | allowed verbs (§5.4) — Chief-chosen, human-approved |
| `grant{at, client, dialog_id, audit_seq}` | the approval evidence; the dialog request/response ids are **bound into the mandate** (§4) |
| `status`: `active` / `stale` / `revoked` | reconcile state; flips are recorded, records are never deleted |
| per-mandate `nonce` counter | scoped, not global: every command carries `mandate_id` + per-mandate nonce; chief→proxy channel tokens are scoped per role (§5.2) |

### 2.1 Path canonicalization — `agent_session_path` is attacker-influenced input

herdr reports `agent_session_path`; a pane's agent chooses what to report. Before it is recorded or compared: **resolve the allowlisted roots first (realpath), then canonicalize the candidate and reject only escapes.** The roots, host-side (the proxy runs beside herdr and reads both trees natively — no cross-boundary assumption): `<repo>/.sandcastle/pi-sessions/` for sandbox panes, `~/.pi/agent/sessions/` for host panes. **Blanket symlink rejection is forbidden** — it breaks legitimate symlinked `~/.pi` home layouts; a path that resolves inside a resolved root is accepted, an escape is refused. The container-side mount path (`/sandcastle/pi-sessions`, read-only) is the Chief's direct read surface for sandbox transcripts; host-pane transcripts reach the container only through the proxy (§7) — never a host-home mount.

### 2.2 Liveness anchor — pid + process-start discriminator

herdr 0.9.5 exposes **no** process-start discriminator (G1 resolved 2026-11-02: the binary-bundled `herdr api schema --json` has zero start/boot-time matches), so the host-side process-start discriminator is **load-bearing and evidence-backed**. The sampled process is the pane's foreground process as named by herdr's `pane.process_info`, in the PID namespace herdr's server lives in — the host for this repo's layout (herdr host-side; a sandbox pane's foreground process is the host-side `docker exec` client, a host pid, while pi itself is observed container-side by the rpc driver). The discriminator reads the **same namespace's process table**: `/proc/<pid>/stat` `starttime` + boot-id where `/proc` exists (Linux), `ps -o lstart=` (parsed `LC_ALL=C`) + `sysctl kern.boottime` on the macOS host — the binding leg is *pid + start discriminator*, not the file's name (owner-ratified generalization, §10.1). The anchor additionally records the foreground process `argv` from `pane.process_info`; per-command re-checks compare it as a secondary leg, which shrinks the macOS same-second pid-reuse window to a reuse running the same argv (accepted residual, §10.1).

### 2.3 Digest semantics — prefix-based

`prefix_digest` = digest over bytes `[0, offset)`. **A match requires `len ≥ offset` with that prefix's digest** — exact-length equality would flap on any benign append. Advancement is legitimate agent work; only advancement **during Chief downtime** is authority-relevant (§3).

## 3. Reconcile-on-start — one path for crash, restart, forgot-to-start

On every Chief start (and periodically thereafter): census → match mandates to live panes → resolve. The match is **strictly conjunctive** — pane exists **and** canonical session path equals the mandate's **and** process live **and** prefix digest matches at the recorded offset. **No OR-fallback**: a failed check never resolves via the remaining fields. **Mismatches go `stale`, never silently re-bind.**

| case | resolution |
| --- | --- |
| all checks hold | authority resumes (class-a, §4.1); logged and **reported to the next attached client** — the reconcile verdict rides the feed's mandate section, which the Chief pulls at startup (chief-bridge §7 pull posture, unchanged) |
| pane exists, session identity changed | mandate `stale`; pane back to observation-only; **class-b fresh-adoption offer** for the new occupant |
| same session path, transcript advanced during downtime | mandate `stale` + class-b offer — the human may have been driving the session (§3.1) |
| pane gone | mandate `stale`; herdr's built-in resume re-binds it when the census again shows the same session path with a live process (§6.4) |

### 3.1 The deliberate false negative, stated as such

The agent's *own* work during Chief downtime is indistinguishable, by digest alone, from a human resume — conjunctive + class-b demotion is the fail-closed call, and its price is availability (the Chief re-asks for authority it may legitimately still hold). Recovery is the human-visible offer, not a silent mandate loss. The happy-path pairing: *herdr restart restores the original pane, no human interaction → re-adopt succeeds without a dialog* (§9.2), and its anti-case: *human resumes an adopted session path in a new pane → no auto-adopt*.

### 3.2 Checks split by site (TOCTOU)

A reconcile-time confirmation is not an authorization. **The digest is not a per-command check**: the agent's own in-flight turn advances the transcript every turn — digest-per-command would invalidate a mandate mid-task. The split: **digest at adoption / reconcile / periodic re-attest** (the offset advances on each attested append); **pane + liveness + canonical path at every command** (§5.2).

## 4. The authority-transition gate — two classes, two rules

| class | situation | rule |
| --- | --- | --- |
| **(a) reconciliation** | mandate exists on disk; the Chief returns from crash/restart/absence and re-establishes command | **automatic, identity-verified, audited, reported — no fresh approval.** A Chief returning after "I forgot to start it" would otherwise wake paralyzed, unable even to ask (it may have no attached client at that moment) |
| **(b) fresh adoption** | no mandate; the agent may be under the human's direct control right now | **human approval at the moment of transfer** (§4.2) |

### 4.1 Class (a) — no dialog, but never silent

Class-a resumption re-verifies the full conjunctive identity (§3), writes an audit record, and reports ("resumed authority over N panes") to the next attached client via the feed's mandate section. A ledger grant the proxy cannot re-verify against a live pane is not class-a — it is §3's `stale` matrix, applied without exception.

### 4.2 Class (b) — the gate mechanism

The confirm dialog is the **rpc driver's dialog surface** — the already-built, fail-closed forwarding policy (chief-bridge §A1.4 as implemented on #294): **zero clients attached → immediate cancel; unanswered with clients → cancel at the SLA; a cancelled dialog is a logged event.** v2 renders class-b confirms through it in two converging shapes:

- **Proxy-proposed → driver-rendered (primary; works with the pinned firstmate ref).** The Chief proposes via `chief.mandate.propose`; the proxy verifies the proposal against policy (§4.3) and parks a **pending proposal** (keyed by canonical session path — one pending proposal per session; a duplicate propose returns the same proposal, never a second grant path). The driver (repo-owned) polls pending proposals over the **driver token** (a second per-start secret minted by `chief.sh` — the Chief's channel token and the driver's token are distinct, so no single token mints authority), raises the confirm to attached clients presenting the proxy's **verified facts**, applies `CHIEF_ADOPTION_SLA_MS`, and reports the answer to the proxy. The proxy attests a grant **only** on its own driver-confirmed record bound to the dialog request/response ids.
- **extension_ui adoption-marker (convergence path).** An `extension_ui` `confirm` raised by a container-side agent whose message carries the adoption marker is recognized by the driver (detection-gated — the exact marker, never a heuristic), rides the same `CHIEF_ADOPTION_SLA_MS`, and reports the same way. Until pinned firstmate ships such a convention this path is inert by design; it exists so the two shapes converge on one SLA, one policy, one attestation (owner-ratified generalization, §10.2). A session is adoptable through **one** gate: a driver-rendered pending proposal and a marker dialog for the same session path are the same pending record — first resolution wins, the other is refused as `proposal_pending`.

**SLA rules (fail-closed posture preserved):** `CHIEF_ADOPTION_SLA_MS` (default 5 minutes) lengthens **only the dialog wait while clients are attached** — the zero-clients→immediate-cancel policy is untouched; and a dialog that times out *with* a human attached resolves to **deny, not adopt**. A denied or cancelled adoption is a logged event at both the driver and the proxy.

### 4.3 What the gate verifies before asking — verified facts, not claims

The dialog presents **verified facts, not claims**: pane id, workspace/tab labels, the detected agent, the canonical `agent_session_path`, and `pane.process_info` foreground argv (the pi process is really there, §6.3). Identity unverifiable (no session path reported, unreadable process view) → **refuse to offer — never offer a guess.** Approval files are an **eligibility hint only, never the approval root** (a pre-seeded list shortlists candidates for the dialog; it never completes an adoption). The broker approval queue is future. **Over-enumerated panes** (any discovery beyond configured servers) default to **class-b, never class-a** — a ledger record matching a pane never upgrades it to class-a by itself (§6.2).

### 4.4 The never-list under any mandate

Under an `active` mandate the Chief may prompt the agent (§5), read its pane/session, and include it in crew reporting. **Never under any mandate**: `pane.release_agent`, `pane.clear_agent_authority`, `pane.close` on a foreign pane (that authority belongs to the pane's own integration); lifecycle verbs (interrupt/exit) **deferred** (§5.4); `agent.start` **rejected** (ADR-0002 — a proxy-spawned host-side pi would need host credentials; recorded as deliberately unused).

### 4.5 Revocation — the human's act

Revocation is the human's act (`bin/chief.sh mandate revoke <id>`, or mandate removal on `chief-home`), audited like adoption. **Revocation is dead at the proxy immediately** — the proxy's record is the authority; a revoked pane returns to observe-only at the next reconcile tick, even if the container never learns. A **stall-timeout auto-revoke** ships at v2: an adopted agent unresponsive past a bounded window flips `stale` + audit — "mandate but unreachable" resolves to inert, never ambiguous. The documented manual escape hatch: the human interrupts or kills an adopted agent directly via herdr — its panes are the human's; without a named escape, "no interrupt at v2" would be an operational dead-end.

## 5. The command channel — mandate-checked, split custody at the proxy

### 5.1 What stays banned

The container never gains raw `herdr.sock` access (unchanged v1 invariant). The container-side command path without the proxy hop is the upstream ask (§8.2), not v2. **No proxy resume-argvs on foreign panes** — that collides with the `herdr:pi` source's authority, and two-source arbitration on one pane is undocumented (G3): foreign host panes restore via herdr's own built-in `pi --session` resume; the mandate re-binds from the census (§6.4).

### 5.2 Split custody — the proxy is the real gate, not a rubber stamp

The Chief **proposes** (tags commands with `mandate_id` + per-mandate nonce); the proxy **verifies** the proposal against policy (scope, identity fields, allowlisted roots) and **attests its own** append-only, fsynced, **checksum-chained** grant ledger that the Chief cannot forge. Per-command the proxy re-checks **pane + liveness + canonical path** against its own census read (a reconcile-time confirmation is not an authorization). Refusals: unknown mandate id, unreadable ledger, sequence/nonce regressions, or a **truncated ledger tail fail closed — never "repaired" into validity**; revocation is dead at the proxy immediately; nonce ordering is per-mandate monotonic; clock skew beyond a bounded window is a refusal. **Security property:** *no command path bypasses the proxy's own attested record, and no single confused writer — Chief or proxy — can mint authority alone.* Chief-side state alone is not a gate. Channel tokens are scoped per role: the Chief's channel token authorizes propose/prompt/read; the separate driver token authorizes dialog confirmations (§4.2); neither alone completes a class-b grant. **Trust-model boundary, stated:** the transcript prefix digest binds *identity* (this is the same session file), not the *integrity of what the human was shown* — the agent can write its own transcript, so the read-back proves continuity, not honesty; the human-side confirmation must originate from the chief's own dialog surface (the driver's offer to attached clients or the human's direct `mandate` verb), never from anything the agent or driver *reports* about what the human saw.

### 5.3 The primary verb: `agent.prompt` — busy = refuse, never queue

Primary command verb `agent.prompt` (herdr 0.9.5: honors bracketed paste; optional `wait` object; **if the agent is already blocked, returns `agent_blocked` without sending input**). **Busy = refuse with a bounded-backoff retryable error — never queue.** Busy is **observed, not assumed**, by any of: herdr-reported agent state `working`; transcript activity within a bounded recency window; a non-shell foreground process (`pane.process_info`). `agent_blocked` covers herdr's blocked state only — pi approval prompts may not surface as `blocked` (G4) — which is exactly why **read-back is the mandatory confirmation half before re-prompt**. The proxy enforces it mechanically: a second prompt against the same mandate inside the read-back window with no intervening successful read-back is refused `readback_required`. Send results report **`delivered` / `confirmed` / `unknown` honestly** — an ack is queue admission, not execution; a send that cannot confirm never reports `confirmed` and never silently re-sends. The raw fallback (`pane.send_text`+Enter) exists **only** behind explicit mandate scope **and** firstmate-grade composer proofs (full-viewport read, payload-or-empty composer before Enter, dialogs-visible refusal) — not shipped by default at v2.

### 5.4 Scope: what v2 commands may do

v2 adopts the data-plane/control-plane split: **prompt + read under a mandate; lifecycle verbs (interrupt/exit) deferred** — a mistyped interrupt through a keyboard-injection channel can destroy in-flight work, and firstmate's per-harness interrupt machinery is not worth duplicating here. Interrupt is plausibly safer than exit and may be pulled forward later — but never faked via `agent.prompt` (a prompt *asking* the agent to interrupt itself is not a control plane). `agent.start` rejected (§4.4). Cooperative adopted-agent extensions (repo-distributed command channel) are a non-goal for v2.

## 6. Census and continuity

### 6.1 One convergent surface, upgraded

All spawn paths (tui.sh broker-attached, plain herdr panes, foreign workspaces) land in the same herdr server — one census covers them. v2 upgrades the proxy's census with `session.snapshot` bootstrap + `events.subscribe` push, and classifies liveness via `pane.process_info` — **registrations lie** (herdr keeps a pi registration after the pi process exits whenever a nested shell sits under the pane's top shell): harness in the foreground group → live; foreground shells only → agent-free; unreadable → `unknown`, refusing adoption rather than trusting a registration.

### 6.2 Enumeration asymmetry — under is conservative, over is the danger

Cover **configured named sessions only** (the default server plus an explicit configured list). Missing = silent gap (panes excluded from command, not wrongly included — they stay at v1 observe-only). Extra = **class-b default**: any discovery path surfacing panes beyond the configured servers defaults them to class-b, never class-a. **Discovery errors fail closed** — no new commands on that server until discovery recovers; zero candidates from a healthy pass is a no-op, not an error.

### 6.3 Liveness classification decides both census and commands

The same classifier (§6.1) decides "the agent this mandate names is still the one running" — the per-command liveness leg (§5.2) and the reconcile process leg (§3) are one mechanism, not two.

### 6.4 herdr restart is a supervision event, not an authority event

A herdr server restart kills pane processes; workspace/tab/pane/label ids survive; restored panes whose processes are gone are husks. Mandates match pane ids but the process/session checks fail → §3's matrix applies. Foreign host panes come back via herdr's built-in `pi --session` resume (G6 validates this live); the mandate re-binds when the census again shows the same `agent_session_path` with a live process — *herdr restart restores the original pane with no human interaction → re-adopt succeeds without a dialog*.

### 6.5 What downtime loses, precisely

| event | survives | lost |
| --- | --- | --- |
| **Chief down** (the motivating cases) | panes, pi processes, session files, herdr state, scrollback | **supervision only** — stated honestly |
| **herdr server restart** | ids, cwd, session files, resumed agents | pane processes; live registrations (husks); dead process's scrollback; in-flight turns |
| **pi crash / pane close** | the session file | in-flight turn; queued follow-ups; pending dialogs |
| **human typed, never submitted** | visible via read while the pane lives | gone with the pane/herdr restart |

## 7. Backfill from history

Two transcript stores, one reader: **sandbox panes** write `.sandcastle/pi-sessions/*.jsonl` (mounted read-only into the container — the Chief reads directly, v1 posture); **foreign host-side panes** write `~/.pi/agent/sessions/--<cwd>--/<ts>_<id>.jsonl` — **not mounted into the container** (a host-home mount widens the boundary for marginal gain). The **proxy reads host-side on demand**: herdr's `agent_session_path` names the exact file; the proxy streams tails into the universe feed / command channel — the v1 feed pattern, extended to a `chief.backfill` read method bounded by the same tail caps. Reading is fail-closed: an unreadable or out-of-allowlist path returns an error, never a guess (§2.1). Chief downtime alone loses nothing but supervision (§6.5): backfill is transcript tails + the feed's 24 h window; older context comes from the session files.

## 8. Upstream asks riding with this ticket (Appendix-A pattern, §8.4)

1. **Enumerate named sessions/machines** (G2 — the evidence claim re-verified against the 0.9.5 schema before recording: only `server.agent_manifests`/`reload_agent_manifests` exist; no session/machine listing).
2. **Extend the scoped-credential ask from report to command tokens** — a future container-side command path without the proxy hop.
3. **Provenance visibility** (`source`, reported-vs-detected) in `agent list`.
4. **Documented two-source arbitration** (G3) if reporting on foreign panes ever becomes desirable.

Recorded here as the durable ask set; filed upstream where a tracker accepts them (status on #312).

## 9. Acceptance criteria

1. **Spec doc** landed and doc-test-pinned (`test/chiefadoptionspec.test.mjs`); implementation lands behind it.
2. **Reconcile matrix** (mandated cases, offline-tested): all-checks-pass → resume + reported; session-path mismatch → `stale` + class-b offer; transcript advancement → `stale` + class-b offer; pane gone → `stale`; **human resumes an adopted session path in a new pane → no auto-adopt**; **herdr restart restores the original pane with no human interaction → re-adopt succeeds without a dialog**.
3. **Gate**: zero clients → immediate cancel; timeout-with-human → deny; `CHIEF_ADOPTION_SLA_MS` lengthens only the attached-wait; unverifiable identity → no offer; grant block carries dialog ids.
4. **Proxy custody**: a forged Chief-side grant fails (Chief-state-alone is not a gate); nonce replay + sequence regression rejected; **truncated ledger tail fails closed**; revocation dead at the proxy immediately; per-command pane+liveness+path re-check proven.
5. **Channel**: busy → refuse-not-queue with retryable error; `agent_blocked` respected; read-back before re-prompt (proxy-enforced); `send_text` fallback gated on scope + composer proofs.
6. **Census**: over-enumerated panes default class-b; discovery errors fail closed.
7. **Path canonicalization**: escapes rejected; symlinked `~` home layouts keep working.
8. **Repo gates**: suite green, coverage map + complexity baseline updated, nocomments clean. Live acceptance (owner-run — the sandbox has no docker/herdr): the G4/G6/G7 probes and an end-to-end adopt → command → revoke on real herdr; runbook on #312.

## 10. Owner-ratified generalizations (2026-11-02, in session — recorded on #312)

### 10.1 The process-start discriminator is portable

#312 names "the host-side `/proc/<pid>/stat` `starttime` + boot-id fallback". `/proc` is Linux-only; herdr and the proxy run on the **macOS host**, where a literal `/proc` implementation never verifies and the liveness leg is inert on the deployment host. Ratified: implement the **constraint** (pid + host-side process-start discriminator, sampled in herdr's namespace) with the portable mechanism — `/proc` starttime+boot-id where present (Linux), `ps -o lstart=` (`LC_ALL=C`) + `sysctl kern.boottime` on macOS. Recorded residuals: `ps lstart` has 1-second resolution and locale-formatted output (parsed under `LC_ALL=C`); same-second pid reuse **running the same argv** aliases (the argv secondary leg shrinks, not closes, this window); `/proc`'s jiffy granularity is strictly better where available — the portable path trades precision for reach.

### 10.2 The class-b confirm originates proxy-proposed → driver-rendered, with the extension_ui marker as the convergence path

#312 names "the rpc driver's extension_ui `confirm` dialog" as the class-b surface. extension_ui confirms are raised by container-side agent code — pinned firstmate has no adoption convention, so the literal reading is inert with the current ref: the gate exists but nothing can pass it. Ratified: both paths (§4.2) — the proxy-proposed → driver-rendered confirm (functional today, separate driver token, same fail-closed policy) plus extension_ui adoption-marker recognition (convergence for when firstmate ships the convention; inert until then). The dialog remains the rpc driver's surface in both shapes: same forwarding policy, same SLA rules, same attestation.

## 11. Traceability

| Spec section | Source |
| --- | --- |
| §1 (amended scope, motivating cases, honesty constraint) | #251 owner direction (quoted on #312); v1 scope sentence chief-bridge.md |
| §2 (mandate shape, deep identity, liveness anchor, digest, scoping) | #251 findings comment 1; #312 binding decisions; G1 host probe (2026-11-02, evidence on #251) |
| §3 (conjunctive reconcile, false negative, checks split by site) | #251 findings comment 2; #312 |
| §4 (two classes, dialog policy, verified facts, never-list, revocation) | #251 + #312; chief-bridge §A1.4; ADR-0002 |
| §5 (split custody, agent.prompt, busy/read-back, scope split) | #312; firstmate agent-control lessons (research note §5.4); secure-channel §3.5 |
| §6 (census asymmetry, liveness classifier, herdr restart) | #312; firstmate herdr-backend (stale registrations); G2/G3/G6 |
| §7 (backfill custody split) | #251 work stream 5; #312 |
| §8 (upstream asks) | #312 §8.4; G2 re-verified |
| §10.1–10.2 (ratified generalizations) | owner session 2026-11-02, recorded on #312 |

## 12. References

#251 (decisions) · #252 (map, closed) · #245 (liveness finding) · #312 (this ticket — binding decisions + ratified generalizations) · [chief-bridge spec](chief-bridge.md) + `test/chiefspec.test.mjs` (v1 + the doc-test pattern) · [secure-herdr-channel spec](secure-herdr-channel.md) §A1.4/§3.5 · ADR-0002 · ADR-0015 · ADR-0018 · ADR-0019 · research note `docs/research/chief-v2-adoption.md` (ephemeral host artifact — **this ticket + this spec are the durable record**) · modules: `bin/lib/chief-mandate.mjs`, `bin/lib/chief-proxy.mjs`, `bin/lib/chief-rpc-driver.mjs`, `bin/chief.sh`
