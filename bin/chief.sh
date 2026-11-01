#!/usr/bin/env bash
# chief.sh — the Chief launcher (chief-bridge spec §2 D1/D2/§5–§6, build
# ticket #254). `bin/chief.sh start` is the only way the Chief appears: after
# a crash or colima reboot it stays down until started (manual-start
# lifecycle, D1; the auto-restart rungs are named upgrade paths, deferred).
# Verbs (D2): start|stop|status|restart|logs|exec|update.
#
# What start does, in order:
#   1. preflight — docker CLI + daemon, the .sandcastle/.env key gate
#      (envcheck, ADR-0002: keys come only from the gate; host env is never
#      inherited into the container), the herdr socket path resolution, and
#      the herdr census tool (the proxy's census read shells the HOST's
#      read-only `herdr agent list`);
#   2. build-if-needed — the Dockerfile.chief image (hash = its bytes; the
#      pinned firstmate ref lives IN the Dockerfile so the hash sees every
#      re-pin);
#   3. a 256-bit chief-scoped token (node:crypto randomBytes, per chief.sh
#      start — the ratified Plan B: the proxy synthesizes the Appendix-A
#      report-only credential; nothing persists);
#   4. the chief proxy as a host subprocess — localhost-only, ephemeral
#      port, report-class allowlist, the audit log's single writer for
#      herdr-surface actions; its chosen port lands in the audit log at
#      startup (§10) and the addr rides HERDR_* env into the container;
#   5. the chief container itself — `--name chief` (single instance by
#      docker fixed name, spec §2), FM_HOME on the chief-home volume,
#      .sandcastle/pi-sessions mounted READ-ONLY, provider keys + models.json
#      from the key gate, and NO push-capable credential anywhere (§6: no
#      GH_TOKEN, no git credential — a real question can never become an
#      in-container prompt, it is structurally unreachable).
#
# `status` is a heartbeat, not an is_running (§5): it probes (a) the
# container, (b) the proxy process, (c) the report-class census channel end
# to end within the SLA, and (d) the audit log (shape, seq continuity,
# freshness) — process-alive ≠ channel-alive, and any partial failure reads
# DEGRADED with the failed probe named, never a bare "up". Exit codes: 0 UP,
# 1 DEGRADED, 2 DOWN.
#
# `restart` re-keys the scoped token (stop+start). `update [NEWREF]` re-pins
# the firstmate ref in Dockerfile.chief, rebuilds and restarts — the pin is
# tracked, diffable content (D3's reviewed allowlist ethos), so the re-pin
# lands as a commit the human owns. `logs` follows the container (+ the
# proxy log); `exec` gets a shell inside for debugging only.
#
# Tailnet identity (ADR-0015): the chief ALWAYS joins the owner's tailnet as
# pi-tui-capt-<container id> — the label is fixed, there is no --name flag.
# The credential is the gate's TAILSCALE_AUTHKEY (ADR-0002), required
# fail-closed like bin/tui.sh (#219 D3+D5); a FAILED runtime join is never
# fatal (the tailnet must never block the chief) and is named by the status
# heartbeat's fifth probe. `stop` is graceful (docker stop --time, the
# ADR-0013 teardown posture) so the ephemeral node leaves the tailnet
# immediately instead of riding the ~30-60 min passive window.
#
# Runtime state lives in .sandcastle/chief/ (pidfile, port file); the audit
# log per spec §6 at .sandcastle/logs/chief-audit.log (+ the kept-previous
# segment). CHIEF_ROOT relocates everything for tests; CHIEF_CENSUS_CMD
# overrides the census read for the same reason (default: =3Dherdr agent list).
# The script is source-safe: tests source the functions; execution happens
# only when run as main.

set -euo pipefail

# ─── Layout (CHIEF_ROOT relocates the whole tree — tests use sandboxes) ────
CHIEF_ROOT="${CHIEF_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
CHIEF_STATE_DIR="${CHIEF_STATE_DIR:-$CHIEF_ROOT/.sandcastle/chief}"
CHIEF_LOGS_DIR="${CHIEF_LOGS_DIR:-$CHIEF_ROOT/.sandcastle/logs}"
CHIEF_AUDIT="$CHIEF_LOGS_DIR/chief-audit.log"
CHIEF_PROXY_LOG="$CHIEF_LOGS_DIR/chief-proxy.log"
CHIEF_PROXY_MODULE="$CHIEF_ROOT/bin/lib/chief-proxy.mjs"
CHIEF_DOCKERFILE="$CHIEF_ROOT/Dockerfile.chief"
CHIEF_ENVF="${CHIEF_ROOT}/.sandcastle/.env"
CHIEF_MODELS="${CHIEF_ROOT}/.sandcastle/models.json"
CHIEF_IMAGE="${CHIEF_IMAGE:-sandcastle-chief:v1}"
CHIEF_HASH_FILE="$CHIEF_STATE_DIR/image-hash"

CHIEF_CONTAINER="chief"      # D2: the named single instance (no lock file)
CHIEF_VOLUME="chief-home"    # D2: FM_HOME as the named volume
CHIEF_FM_HOME="/home/chief"
CHIEF_SESSIONS_TARGET="/sandcastle/pi-sessions"
CHIEF_DIAL_HOST="${CHIEF_DIAL_HOST:-192.168.5.2}"  # colima's user-v2 gateway; gvproxy NATs to host loopback
CHIEF_STATUS_SLA_MS="${CHIEF_STATUS_SLA_MS:-3000}" # §10: the SLA number, set here in the build
CHIEF_STOP_TIMEOUT_SECS="${CHIEF_STOP_TIMEOUT_SECS:-15}" # graceful stop: chief-hold's ≤6s teardown + ≤5s pi kill sit under it (ADR-0013/0015)
CHIEF_AUDIT_FRESHNESS_MS="${CHIEF_AUDIT_FRESHNESS_MS:-86400000}" # generous idle window (§5d)

chief_info()  { printf '%s\n' "[chief] $*"; }
chief_warn()  { printf '%s\n' "[chief] WARNING: $*" >&2; }
chief_die()   { printf '%s\n' "ERROR: $*" >&2; exit 1; }

# ─── Audit (spec §6; the proxy module owns the same format for its actions).
# Lifecycle lines are the one chief.sh writes itself: {ts, seq, actor,
# action_class, target, decision, origin=self}. The seq stays continuous
# across BOTH writers within a segment (chiefAuditLast-style read, then +1).
chief_audit_last_seq() {
  [[ -f $CHIEF_AUDIT ]] || { printf '0'; return 0; }
  tac "$CHIEF_AUDIT" 2>/dev/null || tail -r "$CHIEF_AUDIT" 2>/dev/null || tail -n 100 "$CHIEF_AUDIT" | sed '1!G;h;$!d'
}

chief_audit_seq() { # prints the next seq for the current segment
  local last line seq=""
  last="$(chief_audit_last_seq | head -n 20)"
  while IFS= read -r line; do
    seq="$(printf '%s' "$line" | sed -nE 's/.*"seq":([0-9]+).*/\1/p')"
    [[ -n $seq ]] && break
  done <<<"$last"
  printf '%s' "$(( ${seq:-0} + 1 ))"
}

chief_audit() { # chief_audit ACTION_CLASS TARGET DECISION [ORIGIN]
  local action_class="$1" target="$2" decision="$3" origin="${4:-self}"
  mkdir -p "$CHIEF_LOGS_DIR"
  printf '%s\n' "{\"ts\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"seq\":$(chief_audit_seq),\"actor\":\"chief.sh\",\"action_class\":\"$action_class\",\"target\":\"$target\",\"decision\":\"$decision\",\"origin\":\"$origin\"}" >>"$CHIEF_AUDIT"
}

# ─── The .env value loader (ADR-0002: values come ONLY from the gate file)
chief_env_get() { # chief_env_get KEY — normalized value (quotes stripped once)
  local key="$1" line value
  [[ -f $CHIEF_ENVF ]] || return 1
  line="$(grep -E "^${key}=" "$CHIEF_ENVF" | head -n 1)" || return 1
  value="${line#*=}"
  # one matching quote pair stripped — the envcheck normalization in bash form
  if [[ ${#value} -ge 2 && ( "${value:0:1}" == '"' && "${value: -1}" == '"' || "${value:0:1}" == "'" && "${value: -1}" == "'" ) ]]; then
    value="${value:1:${#value}-2}"
  fi
  printf '%s' "$value"
}

# chief_provider_key_names — the key names models.json references. ONE owner
# (#59 pattern): the container's -e set derives from the same references the
# key gate validated, so launcher and config can never disagree. Empty when
# every provider entry is keyless (the #91 soft shape) — the chief still
# starts; its agents just have no provider credential for channels needing one.
chief_provider_key_names() {
  command -v node >/dev/null 2>&1 || chief_die "node not found — the chief launcher needs node (it runs the proxy and the models.json walk); install node (https://nodejs.org), then re-run."
  [[ -f $CHIEF_MODELS ]] || chief_die "$CHIEF_MODELS missing — run bin/init-repo.sh to provision, then re-run."
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const models = JSON.parse(readFileSync(process.argv[1], "utf8"));
    const names = new Set();
    const walk = (o) => {
      if (!o || typeof o !== "object") return;
      for (const v of Object.values(o)) {
        if (typeof v === "string") {
          const m = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(v.trim());
          if (m) names.add(m[1]);
        } else if (v && typeof v === "object") walk(v);
      }
    };
    walk(models);
    console.log([...names].sort().join("\n"));
  ' "$CHIEF_MODELS"
}

# ─── Preflight ─────────────────────────────────────────────────────────────
chief_preflight() {
  command -v docker >/dev/null 2>&1 || chief_die "docker CLI not found — the Chief runs container-side; install docker/colima and re-run."
  docker info >/dev/null 2>&1 || chief_die "docker daemon unreachable — start colima, then re-run."
  command -v herdr >/dev/null 2>&1 || chief_warn "herdr CLI not found — the proxy's census read shells it; the proxy starts but 'status' stays DEGRADED until herdr is on PATH."
  [[ -f $CHIEF_PROXY_MODULE ]] || chief_die "bin/lib/chief-proxy.mjs missing — run bin/init-repo.sh to provision, then re-run."
  [[ -f $CHIEF_DOCKERFILE ]] || chief_die "Dockerfile.chief missing — run bin/init-repo.sh to provision, then re-run."

  # The key gate (ADR-0002 posture, module-owned classification — same as the
  # other launchers before anything runs).
  source "$CHIEF_ROOT/bin/lib/envcheck.sh" || chief_die "bin/lib/envcheck.sh missing — run bin/init-repo.sh to provision, then re-run."
  env_check_permissions "$CHIEF_ENVF"
  local key_names keys=""
  key_names="$(chief_provider_key_names)" || chief_die "models.json unreadable as JSON — repair $CHIEF_MODELS, then re-run."
  if [[ -n $key_names ]]; then
    while IFS= read -r k; do [[ -n $k ]] && keys+=" $k"; done <<<"$key_names"
    # shellcheck disable=SC2086
    env_require_provider_keys "$CHIEF_ENVF" $keys
    env_assert_key_agreement "$CHIEF_MODELS" $keys
  fi

  # The tailnet key (ADR-0015): the chief ALWAYS joins the tailnet
  # (pi-tui-capt-<container id>), so the gate must hold a real key —
  # launcher-scoped, fail-closed, module-owned classification (the #219
  # D3+D5 posture, identical to bin/tui.sh). Absent/placeholder refuses
  # BEFORE any build; values are never echoed.
  env_require_launcher_keys "$CHIEF_ENVF" TAILSCALE_AUTHKEY

  # The herdr socket path (host plumbing, like HERDR_PANE_ID for the tui):
  # CHIEF_SOCKET_PATH env → .env HERDR_SOCKET_PATH → HERDR_SOCKET_PATH. The
  # container NEVER learns it — the proxy holds it; only the addr leaks to
  # the container via HERDR_BROKER_ADDR.
  CHIEF_SOCKET_PATH="${CHIEF_SOCKET_PATH:-$(chief_env_get HERDR_SOCKET_PATH)}"
  CHIEF_SOCKET_PATH="${CHIEF_SOCKET_PATH:-${HERDR_SOCKET_PATH:-}}"
  [[ -n $CHIEF_SOCKET_PATH ]] || chief_die "herdr socket path unresolved — set HERDR_SOCKET_PATH in .sandcastle/.env (or the environment) to herdr.sock's absolute path, then re-run."
  [[ -S $CHIEF_SOCKET_PATH || "${CHIEF_DOCKER_INFO_SKIP:-0}" == 1 ]] || chief_warn "no socket at $CHIEF_SOCKET_PATH yet — the proxy starts fail-closed if it never appears."
}

# ─── Image build-if-needed (the imagebuild policy shape, single owner of the
# hash formula is imagebuild.sh; the input list is ours: Dockerfile.chief's
# bytes — the pinned firstmate ref and every baked guard live inside them).
chief_build_if_needed() {
  source "$CHIEF_ROOT/bin/lib/imagebuild.sh" || chief_die "bin/lib/imagebuild.sh missing — run bin/init-repo.sh to provision, then re-run."
  local h
  h="$(image_hash_compute "$CHIEF_DOCKERFILE")"
  if image_up_to_date "$CHIEF_IMAGE" "$CHIEF_HASH_FILE" "$h"; then
    chief_info "image $CHIEF_IMAGE up to date (hash matches $CHIEF_HASH_FILE) — skipping build"
    return 0
  fi
  chief_info "building $CHIEF_IMAGE from Dockerfile.chief (hash $(printf '%s' "$h" | head -c 12)…)"
  mkdir -p "$CHIEF_STATE_DIR"
  # shellcheck disable=SC2086 — CHIEF_BUILD_ARGS is an opt-in shlex list
  if npx --yes @ai-hero/sandcastle docker build-image --dockerfile "$CHIEF_DOCKERFILE" --image-name "$CHIEF_IMAGE" ${CHIEF_BUILD_ARGS:-}; then
    docker image inspect "$CHIEF_IMAGE" >/dev/null 2>&1 || chief_die "build claimed success but the image is missing — check sandcastle's build target, then re-run."
    printf '%s\n' "$h" >"$CHIEF_HASH_FILE"
  else
    chief_die "image build failed — fix Dockerfile.chief and re-run (nothing was started)."
  fi
}

# ─── Proxy lifecycle ───────────────────────────────────────────────────────
chief_proxy_pidfile="$CHIEF_STATE_DIR/proxy.pid"
chief_proxy_portfile="$CHIEF_STATE_DIR/proxy.port"
chief_token_env="" # in-memory for THIS shell's start only, never written
chief_run_token() { # mints the 256-bit token (spec §3 Plan B: node:crypto)
  command -v node >/dev/null 2>&1 || chief_die "node not found — cannot mint the chief token; install node, then re-run."
  node -e 'const c=require("node:crypto");process.stdout.write(c.randomBytes(32).toString("hex"))'
}

chief_proxy_start() {
  mkdir -p "$CHIEF_STATE_DIR" "$CHIEF_LOGS_DIR"
  chief_token_env="$(chief_run_token)"
  : >"$CHIEF_PROXY_LOG"
  # The token rides CHIEF_* env into the proxy process (memory, not disk);
  # nothing else knows it until the container env is assembled at docker run.
  ( export CHIEF_SOCKET_PATH="$CHIEF_SOCKET_PATH" CHIEF_AUDIT_PATH="$CHIEF_AUDIT" \
      CHIEF_TOKEN="$chief_token_env" CHIEF_DIAL_HOST="$CHIEF_DIAL_HOST" \
      CHIEF_SESSIONS_DIR="$CHIEF_ROOT/.sandcastle/pi-sessions" \
      CHIEF_CENSUS_CMD="${CHIEF_CENSUS_CMD:-}" CHIEF_CENSUS_DEFAULT="" \
      CHIEF_LOGS_DIR="$CHIEF_LOGS_DIR";
    # A silent exit-code guard: node missing is already a preflight death.
    exec node "$CHIEF_PROXY_MODULE" ) >>"$CHIEF_PROXY_LOG" 2>&1 &
  local pid=$!
  printf '%s\n' "$pid" >"$chief_proxy_pidfile"
  # The proxy prints "listening on 127.0.0.1:PORT" once bound; poll for it.
  local i port=""
  for i in $(seq 1 50); do
    if ! kill -0 "$pid" 2>/dev/null; then
      rm -f "$chief_proxy_pidfile"
      chief_die "chief proxy exited during startup — see $CHIEF_PROXY_LOG (nothing was started)."
    fi
    port="$(sed -nE 's/^listening on 127\.0\.0\.1:([0-9]+) .*/\1/p' "$CHIEF_PROXY_LOG" | tail -n 1)"
    [[ -n $port ]] && break
    sleep 0.1
  done
  [[ -n $port ]] || { kill "$pid" 2>/dev/null || true; rm -f "$chief_proxy_pidfile"; chief_die "chief proxy never bound a port — see $CHIEF_PROXY_LOG (nothing was started)."; }
  printf '%s\n' "$port" >"$chief_proxy_portfile"
  chief_info "chief proxy up: pid $pid, listening 127.0.0.1:$port (container dials $CHIEF_DIAL_HOST:$port)"
}

chief_proxy_stop() {
  local pid
  if [[ -f $chief_proxy_pidfile ]]; then
    pid="$(head -n 1 "$chief_proxy_pidfile")"
    if kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
      local i
      for i in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
      kill -0 "$pid" 2>/dev/null && kill -KILL "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
    rm -f "$chief_proxy_pidfile"
  fi
  rm -f "$chief_proxy_portfile"
}

# ─── Container lifecycle (D1/D2) ───────────────────────────────────────────
chief_container_exists() {
  docker container inspect "$CHIEF_CONTAINER" >/dev/null 2>&1
}

chief_docker_run_args() { # the assembled docker run argv (also under test)
  local args=(
    -d --name "$CHIEF_CONTAINER"
    --restart no    # D1: manual start only; crashes stay down until started
    -v "$CHIEF_VOLUME:$CHIEF_FM_HOME"
    -v "$CHIEF_ROOT/.sandcastle/pi-sessions:$CHIEF_SESSIONS_TARGET:ro"
    -e "FM_BACKEND=herdr"
    -e "FM_HOME=$CHIEF_FM_HOME"
    -e "PI_CODING_AGENT_SESSION_DIR=$CHIEF_FM_HOME/pi-sessions"
    -e "HERDR_ENV=1"
    -e "HERDR_BROKER_ADDR=$CHIEF_DIAL_HOST:$(cat "$chief_proxy_portfile")"
    -e "HERDR_BROKER_TOKEN=$chief_token_env"
    -e "TAILSCALE_AUTHKEY=$(chief_env_get TAILSCALE_AUTHKEY)"   # ADR-0015: gate-delivered; NOT push-capable; exposure class = the -e-injected provider keys (accepted residual)
    -v "$CHIEF_MODELS:$CHIEF_FM_HOME/.pi/agent/models.json:ro"
  )
  local k key_names
  key_names="$(chief_provider_key_names)"
  if [[ -n $key_names ]]; then
    while IFS= read -r k; do
      [[ -n $k ]] || continue
      args+=(-e "$k=$(chief_env_get "$k")")
    done <<<"$key_names"
  fi
  args+=("$CHIEF_IMAGE")
  printf '%s\n' "${args[@]}"
}

chief_start() {
  if chief_container_exists; then
    chief_die "container '$CHIEF_CONTAINER' already exists — run 'bin/chief.sh status' (it may be running or stopped); 'stop' clears the way."
  fi
  if [[ -f $chief_proxy_pidfile ]] && kill -0 "$(head -n 1 "$chief_proxy_pidfile")" 2>/dev/null; then
    chief_die "chief proxy already running — 'stop' first (a start on a live proxy would orphan the old token)."
  fi
  chief_preflight
  chief_build_if_needed
  chief_proxy_start
  local args
  readarray -t args <<<"$(chief_docker_run_args)"
  if docker run "${args[@]}"; then
    chief_audit "lifecycle.start" "container:$CHIEF_CONTAINER proxy:$(cat "$chief_proxy_portfile")" "ALLOW"
    chief_info "chief started — container '$CHIEF_CONTAINER' + proxy alive; 'bin/chief.sh status' is the heartbeat, not 'docker ps'."
  else
    chief_audit "lifecycle.start" "container:$CHIEF_CONTAINER" "DENY"
    chief_proxy_stop
    chief_die "docker run failed — the proxy was reaped (no half-started chief). See 'bin/chief.sh logs'."
  fi
}

chief_stop() {
  if chief_container_exists; then
    if [[ "$(docker container inspect -f '{{.State.Running}}' "$CHIEF_CONTAINER" 2>/dev/null)" == "true" ]]; then
      # Graceful stop (ADR-0013/0015): SIGTERM lets chief-hold.sh log the
      # tailnet node out (≤6s teardown + ≤5s pi kill, both bounded) BEFORE
      # the container dies; a bare SIGKILL would strand the ephemeral node
      # in the ~30-60 min passive window. --time is the backstop; the rm
      # below still lands even if the stop times out.
      docker stop --time="$CHIEF_STOP_TIMEOUT_SECS" "$CHIEF_CONTAINER" >/dev/null || true
    fi
    docker rm -f "$CHIEF_CONTAINER" >/dev/null
    chief_info "container '$CHIEF_CONTAINER' removed."
  fi
  chief_proxy_stop
  chief_audit "lifecycle.stop" "container:$CHIEF_CONTAINER" "ALLOW"
  chief_info "chief stopped."
}

chief_restart() {
  chief_stop
  chief_start   # a fresh start mints a FRESH token — restart re-keys (spec §5)
}

chief_logs() {
  docker logs "$@" "$CHIEF_CONTAINER" 2>&1 || chief_warn "no container logs ('$CHIEF_CONTAINER' missing?)"
  if [[ -f $CHIEF_PROXY_LOG ]]; then
    printf '%s\n' "── chief proxy log (tail 50) ──"
    tail -n 50 "$CHIEF_PROXY_LOG"
  fi
}

chief_exec() {
  local tty_flags=(-i)
  [[ -t 0 ]] && tty_flags+=(-t)
  docker exec "${tty_flags[@]}" "$CHIEF_CONTAINER" "${@:-/bin/sh}"
}

chief_update() {
  local newref="${1:-}" cur
  cur="$(chief_firstmate_ref)"
  if [[ -n $newref && $newref != "$cur" ]]; then
    chief_pin_firstmate_ref "$newref"
  fi
  rm -f "$CHIEF_HASH_FILE"     # forced rebuild — the pin changed on purpose
  chief_restart
  echo "-- Dockerfile.chief pin ($newref changed the tracked file; commit the re-pin)"
  echo "-- live again"
}

chief_firstmate_ref() {
  sed -nE 's/^ARG FIRSTMATE_REF="?([^" ]*)"?.*/\1/p' "$CHIEF_DOCKERFILE" | head -n 1
}

chief_pin_firstmate_ref() {
  local newref="$1" cur
  cur="$(chief_firstmate_ref)"
  [[ $newref =~ ^[0-9A-Za-z][0-9A-Za-z._-]*$ ]] || chief_die "ref '$newref' does not look like a git ref — refusing to pin it."
  sed -i.bak "s/^ARG FIRSTMATE_REF=\"\?[^\"]*\"\?/ARG FIRSTMATE_REF=\"$newref\"/" "$CHIEF_DOCKERFILE"
  rm -f "$CHIEF_DOCKERFILE.bak"
  [[ "$(chief_firstmate_ref)" == "$newref" ]] || chief_die "pin update did not take — edit Dockerfile.chief's ARG FIRSTMATE_REF by hand, then re-run."
  echo "[chief] firstmate ref re-pinned in Dockerfile.chief: $cur → $newref"
  echo "[chief] the pin is tracked, diffable content — commit it: git commit -m \"#254: pin firstmate at $newref\" Dockerfile.chief"
}

# ─── The heartbeat (§5): process-alive ≠ channel-alive ─────────────────────
# chief.sh holds NO token copy (no persistent secrets) — the channel probe
# therefore authenticates with an empty token and classifies the answer:
#   error "unauthorized" → the proxy is bound, the port answers, the protocol
#     speaks — CHANNEL ALIVE (census content is checked inside the
#     authenticated container; host-side we prove reachability, not content)
#   any other reply/timeout → channel dead, named as failed
# Probe (e) — tailnet membership (ADR-0015): a bounded `ts-trial joincheck`
# exec inside the container — BackendState == "Running" AND Self.Online (an
# address alone is weak evidence: local daemon state can answer while the
# node is logged out or unreachable). Prints the classification JSON on
# stdout: not-joined/offline/timeout = failed with the reason named (the
# chief may be UP-but-off-tailnet after an expired key or a control-plane
# outage — never silently).
chief_tailnet_probe() {
  CHIEF_CONTAINER="$CHIEF_CONTAINER" CHIEF_STATUS_SLA_MS="$CHIEF_STATUS_SLA_MS" \
    node --input-type=module -e '
      const { execFileSync } = await import("node:child_process");
      try {
        const out = execFileSync("docker", ["exec", process.env.CHIEF_CONTAINER, "ts-trial", "joincheck"], { timeout: Number(process.env.CHIEF_STATUS_SLA_MS) || 3000, encoding: "utf8" });
        const [state, online] = out.trim().split("\t");
        if (state === "Running" && online === "true") process.stdout.write(JSON.stringify({ ok: true, reason: "" }));
        else if (state === "Running") process.stdout.write(JSON.stringify({ ok: false, reason: "tailnet: backend running but node not online (control plane / DERP unreachable?)" }));
        else if (state === "unknown") process.stdout.write(JSON.stringify({ ok: false, reason: "tailnet: ts-trial could not read tailscale state (daemon down? unsupervised — restart via bin/chief.sh restart)" }));
        else process.stdout.write(JSON.stringify({ ok: false, reason: `tailnet: not joined (BackendState=${state}) — see /home/chief/.tailscale/up.log in the container` }));
      } catch (e) {
        const msg = String(e?.stdout || e?.stderr || e?.message || e);
        if (/not found|unknown command|no such file/i.test(msg)) process.stdout.write(JSON.stringify({ ok: false, reason: "tailnet: ts-trial missing in image — re-pin/rebuild via bin/chief.sh restart" }));
        else if (/timed out|ETIMEDOUT/i.test(msg)) process.stdout.write(JSON.stringify({ ok: false, reason: "tailnet probe timed out (container wedged?)" }));
        else process.stdout.write(JSON.stringify({ ok: false, reason: "tailnet probe failed: " + msg.slice(0, 120) }));
      }
    ' 2>/dev/null || true
}

chief_status() { # prints one verdict line; exit 0/1/2 = UP/DEGRADED/DOWN
  local container_state="" down_reason="" proxy_ok=1 channel_ok=1 audit_ok=1 tailnet_ok=1

  if chief_container_exists; then
    if [[ "$(docker container inspect -f '{{.State.Running}}' "$CHIEF_CONTAINER" 2>/dev/null)" == "true" ]]; then
      container_state="running"
    else
      container_state="stopped"
      down_reason="container exists but is not running"
    fi
  else
    container_state="absent"
    down_reason="container '$CHIEF_CONTAINER' absent — never started (or removed)"
  fi

  local ppid pstat=""
  if [[ -f $chief_proxy_pidfile ]]; then
    ppid="$(head -n 1 "$chief_proxy_pidfile")"
    kill -0 "$ppid" 2>/dev/null && pstat="$(ps -o stat= -p "$ppid" 2>/dev/null || true)"
    if [[ -n $pstat && $pstat != Z* ]]; then
      proxy_ok=1
    elif [[ -n $pstat ]]; then
      proxy_ok=0
    elif kill -0 "$ppid" 2>/dev/null; then
      proxy_ok=1   # no ps available; kill -0 is the only evidence
    else
      proxy_ok=0
    fi
  else
    proxy_ok=0
  fi

  local port="" probe_json=""
  if [[ $proxy_ok -eq 1 && -f $chief_proxy_portfile ]] && port="$(cat "$chief_proxy_portfile")" && command -v node >/dev/null 2>&1; then
    probe_json="$(CHIEF_PROXY_MODULE="$CHIEF_PROXY_MODULE" CHIEF_STATUS_SLA_MS="$CHIEF_STATUS_SLA_MS" \
      node --input-type=module -e '
        const { chiefProbe } = await import("file://" + process.env.CHIEF_PROXY_MODULE);
        const r = await chiefProbe({ port: Number(process.argv[1]), token: "", slaMs: Number(process.env.CHIEF_STATUS_SLA_MS) || 3000 });
        process.stdout.write(JSON.stringify(r));
      ' "$port" 2>/dev/null || true)"
    if [[ $probe_json == *'"error":"unauthorized"'* ]]; then
      channel_ok=1
    else
      channel_ok=0
    fi
  else
    channel_ok=0
  fi

  if [[ -f $CHIEF_AUDIT ]] && command -v node >/dev/null 2>&1; then
    local audit_json
    audit_json="$(CHIEF_PROXY_MODULE="$CHIEF_PROXY_MODULE" CHIEF_AUDIT_FRESHNESS_MS="$CHIEF_AUDIT_FRESHNESS_MS" CHIEF_AUDIT="$CHIEF_AUDIT" \
      node --input-type=module -e '
        const { readFileSync } = await import("node:fs");
        const freshness = Number(process.env.CHIEF_AUDIT_FRESHNESS_MS) || 86400000;
        try {
          const lines = readFileSync(process.env.CHIEF_AUDIT, "utf8").trim().split("\n").filter((l) => l.trim());
          if (!lines.length) { process.stdout.write(JSON.stringify({ ok: false, reason: "audit log empty" })); process.exit(0); }
          const lookback = lines.slice(Math.max(0, lines.length - 20));
          let prev = null, lastTs = null;
          for (const l of lookback) {
            let o; try { o = JSON.parse(l); } catch { process.stdout.write(JSON.stringify({ ok: false, reason: "unparseable audit line" })); process.exit(0); }
            if (typeof o.seq !== "number" || typeof o.ts !== "string" || !o.decision) { process.stdout.write(JSON.stringify({ ok: false, reason: "audit line missing shape" })); process.exit(0); }
            if (prev !== null && o.seq !== prev + 1) { process.stdout.write(JSON.stringify({ ok: false, reason: "audit seq discontinuity" })); process.exit(0); }
            prev = o.seq; lastTs = o.ts;
          }
          const t = Date.parse(lastTs);
          if (!Number.isFinite(t) || Date.now() - t > freshness) { process.stdout.write(JSON.stringify({ ok: false, reason: "audit log stale" })); process.exit(0); }
          process.stdout.write(JSON.stringify({ ok: true, reason: "" }));
        } catch (e) {
          process.stdout.write(JSON.stringify({ ok: false, reason: "audit unreadable: " + (e?.code || e?.message || e) }));
        }
      ' 2>/dev/null || true)"
    [[ $audit_json == *'"ok":true'* ]] && audit_ok=1 || audit_ok=0
  else
    audit_ok=0
  fi

  # Probe (e): tailnet membership (ADR-0015) — the dedicated phase above;
  # N/A (not failed) when the container is down: the DOWN verdict takes
  # precedence before the failures list is ever read.
  if [[ $container_state == "running" ]] && [[ $(chief_tailnet_probe) == *'"ok":true'* ]]; then
    tailnet_ok=1
  else
    tailnet_ok=0
  fi

  if [[ $container_state != "running" ]]; then
    printf '%s\n' "chief status: DOWN ($down_reason)"
    return 2
  fi
  local failures=""
  [[ $proxy_ok -eq 1 ]] || failures+=" proxy-process"
  [[ $channel_ok -eq 1 ]] || failures+=" report-channel"
  [[ $audit_ok -eq 1 ]] || failures+=" audit-log"
  [[ $tailnet_ok -eq 1 ]] || failures+=" tailnet"
  if [[ -n $failures ]]; then
    printf '%s\n' "chief status: DEGRADED (failed probes:$failures — process-alive ≠ channel-alive)"
    return 1
  fi
  printf '%s\n' "chief status: UP (container running, proxy alive, channel within ${CHIEF_STATUS_SLA_MS}ms SLA, audit continuous, tailnet joined)"
  return 0
}

# ─── Verb dispatch (D2) ────────────────────────────────────────────────────
chief_main() {
  local verb="${1:-}"
  [[ -n $verb ]] || { chief_usage; exit 1; }
  shift || true
  case "$verb" in
    start)   chief_start "$@" ;;
    stop)    chief_stop "$@" ;;
    status)  chief_status "$@" ;;
    restart) chief_restart "$@" ;;
    logs)    chief_logs "$@" ;;
    exec)    chief_exec "$@" ;;
    update)  chief_update "$@" ;;
    -h|--help|help) chief_usage ;;
    *) chief_usage; chief_die "unknown verb '$verb'" ;;
  esac
}

chief_usage() {
  cat <<'USAGE'
Chief v1 — the container-side supervisor launcher (chief-bridge spec).

  bin/chief.sh start      provision image if needed, mint token, start proxy + container
  bin/chief.sh stop       reap container + proxy
  bin/chief.sh status     the heartbeat: container, proxy process, report channel SLA, audit health
  bin/chief.sh restart    stop + start (re-keys the scoped token)
  bin/chief.sh logs       container logs + proxy log tail
  bin/chief.sh exec CMD…  debug inside the running chief (defaults to a shell)
  bin/chief.sh update     re-pin the firstmate ref (arg = new ref), rebuild, restart

Manual start only (D1): after a crash or colima reboot the Chief stays down
until you run `start` again. `status` failing probes name themselves; the
audit log (.sandcastle/logs/chief-audit.log) is the only evidence of what
the Chief did (D3).
USAGE
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  chief_main "$@"
fi
