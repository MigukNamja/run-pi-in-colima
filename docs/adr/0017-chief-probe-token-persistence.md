# The status heartbeat's probe credential is persisted next to the start-time state

Date: 2026-11-02
Status: accepted
Supersedes: none
Related: #296 (this ADR), ADR-0002 (env single source), ADR-0015 (chief tailnet identity), chief-bridge spec §3 (Plan B token posture), §5 (the status heartbeat)

## Context

`bin/chief.sh status` probe (c) — the "live report-class census call returning within SLA" heartbeat required by chief-bridge spec §5 — authenticated with an empty token, and the launcher classified the proxy's `unauthorized` refusal as a healthy channel. The verdict inversion defeated §5's process-alive ≠ channel-alive contract for exactly the channel the probe exists to check: a Chief whose report path is dead read UP. The root cause was structural: the token is minted in memory at proxy start and lives only in the proxy process and the container's env, so a later `status` process had no credential to authenticate with — the empty token was not a bug choice, it was the only token available. Fixing the verdict therefore requires the probe credential to survive proxy start in a form a separate `status` process can use.

## Decision

`chief_proxy_start` persists the chief-scoped token to `$CHIEF_STATE_DIR/proxy.token` (written under `umask 077` → 0600), alongside `proxy.pid` and `proxy.port`. `status` reads it, validates the 256-bit hex shape, and authenticates the census probe with it (delivered to the probe process via env, not argv). Healthy requires the full end-to-end reply — hello accepted, `chief.feed` answered with `census.ok` — inside the SLA. Anything else fails the `report-channel` probe and reads DEGRADED, never a bare up: missing token file, malformed token, `unauthorized` refusal, `sla_exceeded`, or a degraded census. `stop` reaps the token file with the rest of the start-time state; every start re-writes it fresh (a stale file from a dead proxy authenticates to nothing — fail closed by re-key).

## The trust surface, and why it is accepted

This puts a secret at rest on the host that previously lived only in memory. It is accepted because the exposure adds nothing an attacker does not already hold, and the bounds are the repo's existing ones:

- **Scope of the leaked capability is unchanged.** The file holds the same chief-scoped token the container already receives via `HERDR_BROKER_TOKEN` env. The proxy surface it authenticates to is the report-class allowlist (observation only, command-class structurally excluded) — a reader of the file gains exactly the container's existing reach, nothing more. There is no command-class escalation hidden in the copy.
- **Protection class matches the repo's keystore precedent.** 0600 like `.sandcastle/.env` (ADR-0002: keys at rest are the gate file's accepted posture), inside `.sandcastle/chief/` which is machine-local and gitignored (`chief/` in `.sandcastle/.gitignore`) — it can never be committed, and `.dockerignore` keeps it out of build contexts.
- **Lifetime is the proxy's lifetime.** Minted per start, reaped on stop, re-keyed on restart. The standing at-rest window is chief start…stop, not an unbounded secret on disk.
- **The threat model bar is untouched.** The secure-channel spec §5 never-list (no raw `herdr.sock`, no LAN binds, no persistent secrets) refers to herdr's cross-boundary credential posture; this copy is the launcher's own loopback probe credential, host-local, guarding a `127.0.0.1`-bound proxy whose capability ceiling is read-only observation.

## Considered options

- **Keep the empty token, treat `unauthorized` as DOWN** — rejected: it was the bug. An `unauthorized` answer proves nothing about the census path; classifying any refusal as alive is the inversion #296 exists to remove.
- **Status derives the token from the container (`docker inspect` env)** — rejected: couples a host-local channel check to the docker daemon and the container's existence (the heartbeat must read DEGRADED, not crash, when the container is gone), and reads credentials out of `docker inspect Config.Env`, a wider exposure than a 0600 file.
- **A second, status-only probe token with its own proxy allowlist entry** — rejected: doubles the credential surface and complicates the proxy for no capability gain; the probe needs exactly what the container's own credential proves.
- **Park the copy in the audit log or `.sandcastle/.env`** — rejected: wrong homes. The audit log is evidence, not a keystore; `.env` is the human-owned gate file that never holds runtime-minted values (ADR-0002).

## Consequences

- `proxy.token` joins the start-time state trio (`proxy.pid`, `proxy.port`, `proxy.token`); launcher tests pin the whole fail-closed matrix — missing, unusable, stale/refused tokens each read DEGRADED naming `report-channel`, and only an authenticated in-SLA census-ok reply reads UP.
- The GLOSSARY **chief token** entry's "never written to disk" and "status holds NO copy" statements are obsolete as of this ADR; the entry now records the persisted probe copy.
- A leaked `proxy.token` is handled by `bin/chief.sh restart` (re-keys; the old copy authenticates to nothing) — the same remediation story as the container env credential it mirrors.

## Amendment (2026-11-05, #357): the 0600 precedent now cites the store

The probe token's 0600-in-gitignored-state posture originally cited `.sandcastle/.env` as the keystore precedent; that file is deleted and the precedent is the credential-proxy store (ADR-0020: host-side secrets live 0600 outside the repo). The token's own home (`.sandcastle/chief/`) is unchanged.
