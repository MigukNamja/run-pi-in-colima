# ADR-0013: The CMD is a stop-path holder — SIGTERM logs the tailnet node out

**Status:** Accepted · 2026-11-01 · implements the stop half of issue #219's decision D1 (the sandbox's tailnet node is ephemeral) · amends [ADR-0007](0007-config-mounted-not-baked.md) (the baked image now ships a second payload script) · resolves issue #225 (the node registered at container start rode the coordination server's ~30–60 min passive logout window after container stop; rapid container recreation briefly showed duplicate nodes).

## Context

Issue #219 gave the sandbox a tailnet identity at container **start**: the entrypoint wrapper starts a userspace `tailscaled` (D4) and joins the tailnet as an ephemeral node named `pi-tui-<container hostname>` (D1+D2), pidfile-guarded by the baked `ts-trial` helper. Nothing logged the node out at **stop**. The image CMD was `sleep infinity` — a process with the default TERM disposition — so `docker stop`'s SIGTERM ended it instantly, the container exited, and the node's removal was left to the coordination server's passive window for ephemeral nodes: roughly 30–60 minutes. A teardown-then-recreate cycle in that window showed two nodes (`pi-tui-<old>`, `pi-tui-<new>`), and a hostname collision after several same-day recreations was a live (if cosmetic) risk.

The fix has one hard constraint, #219's D6: **tailnet trouble must never block pi** — a teardown that hangs must never hang the stop. It also has a mechanics constraint: whatever receives SIGTERM must be **PID 1**, because that is who `docker stop` signals.

Two verified facts pin the mechanics (quoted here once, so they outlive the session that measured them):

- The entrypoint wrapper (`bin/lib/tpl/entrypoint.sh.tpl`) ends with `exec "$@"` — literally its last line. The entrypoint therefore *becomes* the CMD process under the same PID (1). Whatever the CMD is, it runs as PID 1 with no intermediate shell.
- The runner (`@ai-hero/sandcastle` dist, `removeContainer`) issues a **bare** `docker stop <name>` then a bare `docker rm <name>` — no `-t`/`--stop-timeout` — so docker's default 10-second grace applies: SIGTERM first, SIGKILL after 10s.

## Decision

The image CMD changes from `sleep infinity` to a printf-baked `/usr/local/bin/sandcastle-hold.sh` — a POSIX-sh **stop-path holder**: PID 1 that holds the container open, and on SIGTERM/SIGINT runs the tailnet logout, bounded and failure-tolerant, then exits 0:

```sh
term() {
  trap - TERM INT
  if command -v ts-trial >/dev/null 2>&1; then
    timeout 6 ts-trial teardown >/dev/null 2>&1 || true
  fi
  exit 0
}
trap term TERM INT
sleep infinity &
wait "$!"
```

### §1 — Container-side, and why `wait "$!"` not a foreground sleep

The teardown lives in the **image CMD**, not in the launcher: every path that stops the container — the runner's `removeContainer`, a human's `docker stop`, `docker compose down` — signals PID 1, so one trap covers all of them. A launcher-side post-stop hook would cover only the runner's path (and sandcastle exposes no stop hook — only `onSandboxReady`).

The hold is a **background** sleep with `wait "$!"`, not a foreground sleep: a trapped signal interrupts `wait` immediately, while a foreground sleep defers the trap until the sleep exits. Verified in dash (the image's `/bin/sh`): TERM during `sleep infinity & wait "$!"` fires the handler and exits 0; TERM during a foreground `sleep` does not run the handler until the sleep ends. A foreground hold would still have exited cleanly on TERM+sleep-death, but the handler would run *after* an unbounded sleep — no bound, D6 violated in spirit.

The holder's own death is quiet: `trap - TERM INT` first, so a double TERM during teardown cannot re-enter; `|| true` swallows every teardown failure; the function ends in `exit 0` so `docker stop` always reports a clean stop (a trapped stop that returned the trap's last status could surface 128+signal noise as the container exit code).

### §2 — The bound, and the D6 invariant

`timeout 6` bounds the teardown at 6 seconds, strictly under the runner's bare-stop 10s grace: a wedged `ts-trial teardown` (dead socket, hung control-plane call) burns at most 6s and then docker's SIGKILL backstop applies. Every degradation path lands on the passive window, never on a hung stop:

- `ts-trial` missing (corrupt image) → `command -v` guard skips the call;
- `timeout` missing → exit 127 → `|| true`. (`timeout` is coreutils, an Essential package in the debian base — `node:22-bookworm` — so its presence is a base-image guarantee, not a build step; the guard-free call is deliberate: the degradation path is documented and the holder stays 6 lines.)
- teardown fails or hangs → `|| true` after at most 6s (or SIGKILL at 10s worst case).

The AFK image is untouched (D5 holds: the AFK sandbox has no tailnet identity, so it has nothing to log out; its CMD stays `sleep infinity`).

**Accepted residual:** deaths no signal reaches — `docker kill`, OOM kill, VM poweroff, a dockerd shutdown that escalates to SIGKILL — never run the trap, and those nodes ride the passive window exactly as before. The window is now the *exception* path (abrupt deaths), not the common path (every graceful stop). A hard-dead container's `/home/agent/.tailscale` state dies with its writable layer — sandcastle `rm`s the container after stop and mints a fresh one per run — so no stale daemon state can leak across containers; the residual is control-plane registration only.

### §3 — The zombie defect this exposed in `ts-trial` (same commit, same defect class)

The pre-#225 PID 1 (`sleep`) never reaped children, so every tailscaled that died in the sandbox lingered as a zombie. Measured live: four `Z (tailscaled)` entries accumulated. That broke `ts-trial start`'s `alive()` guard twice over: `kill -0` succeeds on a zombie, so a post-crash start false-positived "already running", and `ts-trial stop`'s graceful wait looped its full budget against a dead PID — **5172 ms measured, 210 ms after the fix**. `alive()` now reads the process state field from `/proc/$p/stat` and treats `Z` as dead (cutting at the first `)` is safe: the preceding `comm` check pinned the name to `tailscaled`). The holder also removes the zombie *source* going forward: dash as PID 1 reaps adopted orphans (verified — a reparented dead child leaves no Z entry), and the state-field check keeps the guard honest regardless of who reaps.

### §4 — Verification (no live tailnet required)

- **Offline trap contract** (`test/holdscript.test.mjs`): extracts the exact printf-baked bytes from `bin/lib/tpl/Dockerfile.tpl` (the bytes the image RUN writes — render==golden is separately pinned), asserts `sh -n` acceptance and the contract anchors (`timeout 6`, `trap term TERM INT`, background hold, `exit 0`), then runs the script with a stubbed `ts-trial`+`timeout` on PATH and SIGTERMs it: exactly one `teardown` invocation, exit 0, fast.
- **Live stop-path probe** (the battery's smoke set, `bin/lib/interactivebuild.sh`): `docker run -d` the real image (real ENTRYPOINT+CMD), `docker stop` it, assert `.State.ExitCode == 0` and the whole probe < 8s. A broken trap is loud in both axes: the container rides the grace and dies 137 (SIGKILL), and the elapsed check fires. The build-time container has no authkey, so the entrypoint's tailscale block is inert and the teardown is the pidfile/socket-guarded no-op — the **trap** is what's under test, never the control plane. A 1s settle before the stop waits out the trap-install window (a stop landing before `trap` would default-die 143 — a false failure).
- **Re-blessed in the same commit** (ADR-0007/ADR-0010 discipline): `Dockerfile.golden` + `entrypoint.sh.golden`, the `PIMIRROR_TPL_SHA_DOCKERFILE` stamp constant, the live rendered `.sandcastle/` copies, and the characterization suite's docker-call counts (the battery grows 8→12 logged calls: run/stop/inspect/rm for the stop-path probe). The #168 refusal-trace census is a deliberate ratchet, re-frozen with the one new site named each time: this change adds exactly one refusal site (the stop-path smoke's die), which accounts for the population 75→76, the `bin/init-repo.sh` mention 50→51, the `-A3`/`-d`/`$cid`/`$IMAGE` tallies (all tokens of the new site's inspect-with recipe), and the `docker` tool count 6→7.

## Consequences

- Every graceful stop (`docker stop` from any caller) removes the tailnet node immediately: no duplicate-node window around teardown-and-recreate, no stale `pi-tui-<hostname>` squatting on the name.
- `docker stop` stays fast and clean in every failure mode; the 30–60 min passive window survives only for deaths that no signal reaches.
- The CMD is no longer a no-op process: it is repo-owned, printf-baked shell under the same template/golden/stamp discipline as the entrypoint — it renders, hashes, and re-blesses together with the rest of the image payloads.
- `ts-trial stop` after a daemon crash is ~200 ms instead of ~5 s, and `ts-trial start` no longer accepts a zombie as "already running".
