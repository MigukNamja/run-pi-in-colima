# The Chief joins the tailnet as pi-tui-capt-<container id>

The Chief container was designed credential-free (chief-bridge spec §6: no push-capable credential anywhere), so wiring it onto the tailnet needs its why on record. Owner decision (2026-11-01): the Chief ALWAYS joins the owner's tailnet as `pi-tui-capt-<container id>` — the recognizable name is the point ("capt", the pirate-theme short of captain) — using the SAME reusable ephemeral `TAILSCALE_AUTHKEY` the TUI sandbox already rides: ADR-0002 gate delivery, fail-closed like `bin/tui.sh` (absent/placeholder key refuses the start, because "always joins" is only honest if a keyless start cannot happen). The key is not push-capable, so the no-push-credential bar stands; the honest cost is recorded in the spec §6: the tailnet is a second egress path that bypasses the audited chief proxy, bounded by tailnet ACLs rather than the allowlist. Runtime join failures are never fatal — the tailnet must never block the Chief — and are surfaced instead by the status heartbeat's fifth probe (e), the same process-alive ≠ channel-alive doctrine. `TS_DIR` lives on the `chief-home` volume and `stop` is graceful (`docker stop --time`, the ADR-0013 teardown posture), so the node identity survives re-creates and the ephemeral node leaves the tailnet immediately on stop instead of squatting in the ~30–60 min passive window.

## Considered options

- TUI-parity flag (`bin/tui.sh --name capt`) — rejected: the owner wants the CHIEF's node named, launched from its own script, no flags.
- A distinct `pi-chief-capt-` prefix — rejected: the owner chose `pi-tui-capt-` explicitly (nothing in the repo keys off the prefix; verified).
- Tailscale SSH off by default behind an env flag (advisor recommendation) — rejected by owner: always on, ACL-governed, TUI parity.
- Degraded start without the key — rejected: contradicts "always joins"; fail-closed instead.

## Consequences

- `bin/chief.sh start` hard-requires a real `TAILSCALE_AUTHKEY` in `.sandcastle/.env` (same precondition as `bin/tui.sh`; reusable + ephemeral, else the second start fails at the control plane). The requirement is **scoped to start-like paths** (`start`/`restart`/`update` inherit it via the start path); `stop`/`status`/`logs`/`exec` run keyless — a rotated or expired key must never strand a running chief the owner cannot stop or inspect.
- The key's exposures (argv inside container `ps`, `docker inspect` `Config.Env`) are accepted residuals, same class as the `-e`-injected provider keys.
- The build now depends on `pkgs.tailscale.com` at build time (the TUI image already did); sha256 verification mitigates supply chain, not version drift — "stable" floats per rebuild.
- Probe (e) keys off `ts-trial joincheck` (`BackendState == "Running"` and `Self.Online`), not address presence — local daemon state can answer while the node is logged out or unreachable. `tailscaled` runs unsupervised as a PID-1 child: if it dies nothing restarts it, and the probe is the self-reporting surface (DEGRADED names it), not a silent gap.
- The node name's `<id>` is the docker-default container hostname (the container id). `bin/chief.sh` must never pass `--hostname`: a fixed one would make every chief claim the same tailnet name, and with a reusable key the second start would displace the first (test-guarded).

## Amendment (2026-11-05, #357): the chief's `TAILSCALE_AUTHKEY` comes from the store's forwards.env

`bin/chief.sh` reads `TAILSCALE_AUTHKEY` from the credential-proxy store's `forwards.env` (`CHIEF_PROXY_STORE_DIR`, default `~/.sandcastle-secrets`) instead of `.sandcastle/.env` (deleted). The start-scoped hard requirement and the keyless stop/status/logs/exec posture are unchanged.
