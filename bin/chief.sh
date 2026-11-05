#!/usr/bin/env bash

set -euo pipefail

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

CHIEF_CONTAINER="${CHIEF_CONTAINER:-chief}"
CHIEF_VOLUME="${CHIEF_VOLUME:-chief-home}"
CHIEF_FM_HOME="/home/chief"
CHIEF_SESSIONS_TARGET="/sandcastle/pi-sessions"
CHIEF_DIAL_HOST="${CHIEF_DIAL_HOST:-192.168.5.2}"
CHIEF_STATUS_SLA_MS="${CHIEF_STATUS_SLA_MS:-3000}"
CHIEF_STOP_TIMEOUT_SECS="${CHIEF_STOP_TIMEOUT_SECS:-15}"
CHIEF_START_LIVENESS_SECS="${CHIEF_START_LIVENESS_SECS:-2}"
CHIEF_AUDIT_FRESHNESS_MS="${CHIEF_AUDIT_FRESHNESS_MS:-86400000}"
CHIEF_AUDIT_LOCK_WAIT_SECS="${CHIEF_AUDIT_LOCK_WAIT_SECS:-5}"
CHIEF_AUDIT_LOCK_STALE_SECS="${CHIEF_AUDIT_LOCK_STALE_SECS:-2}"

chief_info()  { printf '%s\n' "[chief] $*"; }
chief_warn()  { printf '%s\n' "[chief] WARNING: $*" >&2; }
chief_die()   { printf '%s\n' "ERROR: $*" >&2; exit 1; }

chief_audit_last_seq() {
  [[ -f $CHIEF_AUDIT ]] || { printf '0'; return 0; }
  tac "$CHIEF_AUDIT" 2>/dev/null || tail -r "$CHIEF_AUDIT" 2>/dev/null || tail -n 100 "$CHIEF_AUDIT" | sed '1!G;h;$!d'
}

chief_audit_seq() {
  local last line seq=""
  last="$(chief_audit_last_seq | head -n 20)"
  while IFS= read -r line; do
    seq="$(printf '%s' "$line" | sed -nE 's/.*"seq":([0-9]+).*/\1/p')"
    [[ -n $seq ]] && break
  done <<<"$last"
  printf '%s' "$(( ${seq:-0} + 1 ))"
}

chief_audit_lock_acquire() {
  local lock="$1" holder="" mtime="" stale=0
  local deadline=$(( $(date +%s) + CHIEF_AUDIT_LOCK_WAIT_SECS ))
  while :; do
    if ( set -o noclobber; : >"$lock" ) 2>/dev/null; then
      if printf '%s\n' "$$" >"$lock" 2>/dev/null; then
        return 0
      fi
      rm -f "$lock" 2>/dev/null || true
      return 1
    fi
    stale=0
    holder="$(head -n 1 "$lock" 2>/dev/null || true)"
    if [[ $holder =~ ^[0-9]+$ ]] && ! kill -0 "$holder" 2>/dev/null; then
      stale=1
    fi
    if [[ $stale -eq 0 ]]; then
      mtime="$(stat -c %Y "$lock" 2>/dev/null || stat -f %m "$lock" 2>/dev/null || echo 0)"
      [[ $mtime =~ ^[0-9]+$ ]] || mtime=0
      [[ $mtime -gt 0 ]] && (( $(date +%s) - mtime >= CHIEF_AUDIT_LOCK_STALE_SECS )) && stale=1
    fi
    if [[ $stale -eq 1 ]]; then
      rm -f "$lock" 2>/dev/null || true
      continue
    fi
    [[ $(date +%s) -lt $deadline ]] || return 1
    sleep 0.02
  done
}

chief_audit_lock_release() {
  rm -f "$1" 2>/dev/null || true
}

chief_audit() { # chief_audit ACTION_CLASS TARGET DECISION [ORIGIN]
  local action_class="$1" target="$2" decision="$3" origin="${4:-self}"
  local lock="$CHIEF_AUDIT.lock" held=0
  mkdir -p "$CHIEF_LOGS_DIR"
  if chief_audit_lock_acquire "$lock"; then
    held=1
  else
    chief_warn "audit lock contested after ${CHIEF_AUDIT_LOCK_WAIT_SECS}s — appending unlocked (evidence over ordering)"
  fi
  printf '%s\n' "{\"ts\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"seq\":$(chief_audit_seq),\"actor\":\"chief.sh\",\"action_class\":\"$action_class\",\"target\":\"$target\",\"decision\":\"$decision\",\"origin\":\"$origin\"}" >>"$CHIEF_AUDIT"
  if [[ $held -eq 1 ]]; then
    chief_audit_lock_release "$lock"
  fi
}

# ─── The .env value loader (ADR-0002: values come ONLY from the gate file)
chief_env_get() { # chief_env_get KEY — normalized value (quotes stripped once)
  local key="$1" line value
  if [[ -e $CHIEF_ENVF && ! -r $CHIEF_ENVF ]]; then
    chief_die "$CHIEF_ENVF is not readable — fix its permissions (0600, gitignored), then re-run."
  fi
  line="$(grep -E "^${key}=" "$CHIEF_ENVF" 2>/dev/null | head -n 1 || true)"
  value="${line#*=}"
  # one matching quote pair stripped — the envcheck normalization in bash form
  if [[ ${#value} -ge 2 && ( "${value:0:1}" == '"' && "${value: -1}" == '"' || "${value:0:1}" == "'" && "${value: -1}" == "'" ) ]]; then
    value="${value:1:${#value}-2}"
  fi
  printf '%s' "$value"
}

# chief_provider_key_names — the key names models.json references. ONE owner
# (#59 pattern): the container's -e set derives from the same references the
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

chief_preflight() {
  command -v docker >/dev/null 2>&1 || chief_die "docker CLI not found — the Chief runs container-side; install docker/colima and re-run."
  docker info >/dev/null 2>&1 || chief_die "docker daemon unreachable — start colima, then re-run."
  command -v herdr >/dev/null 2>&1 || chief_warn "herdr CLI not found — the proxy's census read shells it; the proxy starts but 'status' stays DEGRADED until herdr is on PATH."
  [[ -f $CHIEF_PROXY_MODULE ]] || chief_die "bin/lib/chief-proxy.mjs missing — run bin/init-repo.sh to provision, then re-run."
  [[ -f $CHIEF_DOCKERFILE ]] || chief_die "Dockerfile.chief missing — run bin/init-repo.sh to provision, then re-run."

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

  env_require_launcher_keys "$CHIEF_ENVF" TAILSCALE_AUTHKEY

  CHIEF_SOCKET_PATH="${CHIEF_SOCKET_PATH:-$(chief_env_get HERDR_SOCKET_PATH)}"
  CHIEF_SOCKET_PATH="${CHIEF_SOCKET_PATH:-${HERDR_SOCKET_PATH:-}}"
  [[ -n $CHIEF_SOCKET_PATH ]] || chief_die "herdr socket path unresolved — set HERDR_SOCKET_PATH in .sandcastle/.env (or the environment) to herdr.sock's absolute path, then re-run."
  [[ -S $CHIEF_SOCKET_PATH || "${CHIEF_DOCKER_INFO_SKIP:-0}" == 1 ]] || chief_warn "no socket at $CHIEF_SOCKET_PATH yet — the proxy starts fail-closed if it never appears."
}

chief_toolchain_smoke() {
  local img="$1"
  printf '==> Smoke test: chief toolchain inside %s (manifest verify + headless chromium launch)...\n' "$img"
  docker run --rm --entrypoint sh "$img" -c '
    set -e
    n=0
    while read -r name version; do
      command -v "$name" >/dev/null 2>&1 || { echo "MISSING tool: $name" >&2; exit 1; }
      "$name" --version >/dev/null 2>&1 || { echo "tool $name does not run" >&2; exit 1; }
      n=$((n + 1))
    done < /opt/chief-toolchain/manifest
    timeout 60 chromium --headless=new --no-sandbox --disable-gpu --disable-dev-shm-usage --dump-dom about:blank | grep -qi "<html" \
      || { echo "headless chromium launch failed" >&2; exit 1; }
    echo "verified $n manifest tools; headless chromium launched"
  ' \
    || chief_die "chief toolchain smoke test failed — the image must not go live unverified. Inspect with: docker run --rm --entrypoint sh $img -c 'cat /opt/chief-toolchain/manifest'
Steps: 1) read the failing probe's line above; 2) fix the Dockerfile.chief block it names (the pins are tracked ARGs — a bump is a reviewed commit); 3) re-run bin/chief.sh start (or restart).
Evidence: the failing probe's output is printed above."
  printf '==> chief toolchain verified in image (manifest tools resolve and run; headless chromium launches).\n'
}

chief_build_if_needed() {
  source "$CHIEF_ROOT/bin/lib/imagebuild.sh" || chief_die "bin/lib/imagebuild.sh missing — run bin/init-repo.sh to provision, then re-run."
  mkdir -p "$CHIEF_STATE_DIR"
  IMAGE_BUILD_ARGS="${CHIEF_BUILD_ARGS:-}" IMAGE_SMOKE=chief_toolchain_smoke image_ensure "$CHIEF_IMAGE" "$CHIEF_DOCKERFILE" "" "$CHIEF_HASH_FILE" "" 0
}

chief_proxy_pidfile="$CHIEF_STATE_DIR/proxy.pid"
chief_proxy_portfile="$CHIEF_STATE_DIR/proxy.port"
chief_proxy_tokenfile="$CHIEF_STATE_DIR/proxy.token"
chief_proxy_driver_tokenfile="$CHIEF_STATE_DIR/proxy.driver-token"
chief_mandate_dir="$CHIEF_STATE_DIR/mandates"
chief_mandate_ledger="$CHIEF_STATE_DIR/mandate-ledger.jsonl"
chief_allowlist_roots="$CHIEF_ROOT/.sandcastle/pi-sessions:$HOME/.pi/agent/sessions"
chief_token_env=""
chief_driver_token_env=""
chief_run_token() {
  command -v node >/dev/null 2>&1 || chief_die "node not found — cannot mint the chief token; install node, then re-run."
  node -e 'const c=require("node:crypto");process.stdout.write(c.randomBytes(32).toString("hex"))'
}

chief_proxy_start() {
  mkdir -p "$CHIEF_STATE_DIR" "$CHIEF_LOGS_DIR" "$chief_mandate_dir"
  rm -f "$chief_proxy_tokenfile" "$chief_proxy_driver_tokenfile"
  chief_token_env="$(chief_run_token)" \
    || chief_die "chief token mint failed — node produced no token; check node, then re-run."
  chief_driver_token_env="$(chief_run_token)" \
    || chief_die "driver token mint failed — node produced no token; check node, then re-run."
  ( umask 077; printf '%s\n' "$chief_token_env" >"$chief_proxy_tokenfile" ) \
    || chief_die "chief token persist failed — cannot write $chief_proxy_tokenfile; check the state dir, then re-run."
  ( umask 077; printf '%s\n' "$chief_driver_token_env" >"$chief_proxy_driver_tokenfile" ) \
    || chief_die "driver token persist failed — cannot write $chief_proxy_driver_tokenfile; check the state dir, then re-run."
  : >"$CHIEF_PROXY_LOG"
  ( export CHIEF_SOCKET_PATH="$CHIEF_SOCKET_PATH" CHIEF_AUDIT_PATH="$CHIEF_AUDIT" \
      CHIEF_TOKEN="$chief_token_env" CHIEF_DRIVER_TOKEN="$chief_driver_token_env" CHIEF_DIAL_HOST="$CHIEF_DIAL_HOST" \
      CHIEF_BIND_HOST="${CHIEF_BIND_HOST:-}" \
      CHIEF_SESSIONS_DIR="$CHIEF_ROOT/.sandcastle/pi-sessions" \
      CHIEF_MANDATE_DIR="$chief_mandate_dir" CHIEF_LEDGER_PATH="$chief_mandate_ledger" \
      CHIEF_ALLOWLIST_ROOTS="$chief_allowlist_roots" \
      CHIEF_CENSUS_CMD="${CHIEF_CENSUS_CMD:-}" CHIEF_CENSUS_DEFAULT="" \
      CHIEF_LOGS_DIR="$CHIEF_LOGS_DIR";
    exec node "$CHIEF_PROXY_MODULE" ) >>"$CHIEF_PROXY_LOG" 2>&1 &
  local pid=$!
  printf '%s\n' "$pid" >"$chief_proxy_pidfile"
  local i port="" listen=""
  for i in $(seq 1 50); do
    if ! kill -0 "$pid" 2>/dev/null; then
      rm -f "$chief_proxy_pidfile" "$chief_proxy_tokenfile"
      chief_die "chief proxy exited during startup — last log line: $(tail -n 1 "$CHIEF_PROXY_LOG" 2>/dev/null || echo none) — see $CHIEF_PROXY_LOG (nothing was started)."
    fi
    listen="$(sed -nE 's/^listening on ([0-9.]+:[0-9]+) .*/\1/p' "$CHIEF_PROXY_LOG" | tail -n 1)"
    port="${listen##*:}"
    [[ -n $port ]] && break
    sleep 0.1
  done
  [[ -n $port ]] || { kill "$pid" 2>/dev/null || true; rm -f "$chief_proxy_pidfile" "$chief_proxy_tokenfile" "$chief_proxy_driver_tokenfile"; chief_die "chief proxy never bound a port — see $CHIEF_PROXY_LOG (nothing was started)."; }
  printf '%s\n' "$port" >"$chief_proxy_portfile"
  chief_info "chief proxy up: pid $pid, listening $listen (container dials $CHIEF_DIAL_HOST:$port)"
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
  rm -f "$chief_proxy_portfile" "$chief_proxy_tokenfile" "$chief_proxy_driver_tokenfile"
}

chief_container_exists() {
  docker container inspect "$CHIEF_CONTAINER" >/dev/null 2>&1
}

chief_docker_run_args() {
  local args=(
    -d --name "$CHIEF_CONTAINER"
    --restart no
    --log-driver json-file
    --log-opt max-size=10m
    --log-opt max-file=3
    -v "$CHIEF_VOLUME:$CHIEF_FM_HOME"
    -v "$CHIEF_ROOT/.sandcastle/pi-sessions:$CHIEF_SESSIONS_TARGET:ro"
    -e "FM_BACKEND=herdr"
    -e "FM_HOME=$CHIEF_FM_HOME"
    -e "PI_CODING_AGENT_SESSION_DIR=$CHIEF_FM_HOME/pi-sessions"
    -e "HERDR_ENV=1"
    -e "HERDR_BROKER_ADDR=$CHIEF_DIAL_HOST:$(cat "$chief_proxy_portfile")"
    -e "HERDR_BROKER_TOKEN=$chief_token_env"
    -e "CHIEF_PROXY_HOST=$CHIEF_DIAL_HOST"
    -e "CHIEF_PROXY_PORT=$(cat "$chief_proxy_portfile")"
    -e "CHIEF_DRIVER_TOKEN=$chief_driver_token_env"
    -e "TAILSCALE_AUTHKEY=$(chief_env_get TAILSCALE_AUTHKEY)"
    -e "CHIEF_FORCE_RESEED=${chief_force_reseed:-0}"
    -v "$CHIEF_MODELS:$CHIEF_FM_HOME/.pi/agent/models.json:ro"
  )
  local k key_names
  key_names="$(chief_provider_key_names)" \
    || chief_die "provider key-name walk failed — check node and $CHIEF_MODELS, then re-run."
  if [[ -n $key_names ]]; then
    while IFS= read -r k; do
      [[ -n $k ]] || continue
      args+=(-e "$k=$(chief_env_get "$k")")
    done <<<"$key_names"
  fi
  args+=("$CHIEF_IMAGE")
  printf '%s\n' "${args[@]}"
}

chief_start_liveness_gate() {
  sleep "$CHIEF_START_LIVENESS_SECS"
  local liveness
  if liveness="$(docker container inspect -f '{{.State.Running}}' "$CHIEF_CONTAINER" 2>/dev/null)" && [[ $liveness == true ]]; then
    chief_audit "lifecycle.start" "container:$CHIEF_CONTAINER proxy:$(cat "$chief_proxy_portfile")" "ALLOW"
    chief_info "chief started — container '$CHIEF_CONTAINER' + proxy alive; 'bin/chief.sh status' is the heartbeat, not 'docker ps'."
    return 0
  fi
  chief_audit "lifecycle.start" "container:$CHIEF_CONTAINER" "DENY"
  if [[ ${liveness:-} == false ]]; then
    mkdir -p "$CHIEF_LOGS_DIR"
    docker logs "$CHIEF_CONTAINER" >"$CHIEF_LOGS_DIR/chief-start-failure.log" 2>&1 || true
    printf '%s\n' "── container log tail (the boot failure is in here) ──" >&2
    docker logs --tail 20 "$CHIEF_CONTAINER" >&2 2>&1 || true
    docker rm -f "$CHIEF_CONTAINER" >/dev/null 2>&1 || true
    chief_proxy_stop
    chief_die "container '$CHIEF_CONTAINER' died within the start liveness window (${CHIEF_START_LIVENESS_SECS}s) — the chief did not start; proxy reaped, container removed, no half-started chief. Full logs: $CHIEF_LOGS_DIR/chief-start-failure.log"
  fi
  chief_die "could not confirm liveness of '$CHIEF_CONTAINER' (docker inspect gave no answer) — nothing torn down; 'bin/chief.sh status' is the heartbeat, 'bin/chief.sh stop' clears the way for a re-run."
}

chief_start() {
  local a
  for a in "$@"; do
    case "$a" in
      --force-reseed) chief_force_reseed=1 ;;
      *) chief_die "unknown start argument '$a' — 'start' accepts only --force-reseed (re-seed the volume's firstmate checkout even over preserved local work)." ;;
    esac
  done
  if chief_container_exists; then
    chief_die "container '$CHIEF_CONTAINER' already exists — run 'bin/chief.sh status' (it may be running or stopped); 'stop' clears the way."
  fi
  if [[ -f $chief_proxy_pidfile ]] && kill -0 "$(head -n 1 "$chief_proxy_pidfile")" 2>/dev/null; then
    chief_die "chief proxy already running — 'stop' first (a start on a live proxy would orphan the old token)."
  fi
  chief_preflight
  [[ $CHIEF_START_LIVENESS_SECS =~ ^[0-9]+([.][0-9]+)?$ ]] || chief_die "CHIEF_START_LIVENESS_SECS='$CHIEF_START_LIVENESS_SECS' is not a number of seconds — set it to e.g. 2, then re-run."
  chief_build_if_needed
  chief_proxy_start
  local args=() line
  while IFS= read -r line; do args+=("$line"); done <<<"$(chief_docker_run_args)"
  if docker run "${args[@]}"; then
    chief_start_liveness_gate
  else
    chief_audit "lifecycle.start" "container:$CHIEF_CONTAINER" "DENY"
    chief_proxy_stop
    chief_die "docker run failed — the proxy was reaped (no half-started chief). See 'bin/chief.sh logs'."
  fi
}

chief_stop() {
  if chief_container_exists; then
    if [[ "$(docker container inspect -f '{{.State.Running}}' "$CHIEF_CONTAINER" 2>/dev/null)" == "true" ]]; then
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
  chief_start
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

chief_rpc() {
  chief_container_exists || chief_die "container '$CHIEF_CONTAINER' does not exist — 'bin/chief.sh start' first; 'status' is the heartbeat."
  docker exec -i "$CHIEF_CONTAINER" /usr/local/bin/chief-rpc-driver client
}

chief_prompt() {
  [[ $# -ge 1 ]] || chief_die "usage: bin/chief.sh prompt MESSAGE — one-shot prompt; the reply prints after the run settles."
  chief_container_exists || chief_die "container '$CHIEF_CONTAINER' does not exist — 'bin/chief.sh start' first; 'status' is the heartbeat."
  docker exec "$CHIEF_CONTAINER" /usr/local/bin/chief-rpc-driver prompt "$@"
}

chief_update() {
  chief_force_reseed=0
  local rest=() a
  for a in "$@"; do
    case "$a" in
      --force-reseed) chief_force_reseed=1 ;;
      -*) chief_die "unknown update argument '$a' — 'update' accepts a git ref and/or --force-reseed." ;;
      *) rest+=("$a") ;;
    esac
  done
  local newref="${rest[0]:-}" cur
  [[ ${#rest[@]} -le 1 ]] || chief_die "update takes at most one git ref (got ${#rest[@]} positionals)."
  cur="$(chief_firstmate_ref)"
  if [[ -n $newref && $newref != "$cur" ]]; then
    chief_pin_firstmate_ref "$newref"
  fi
  rm -f "$CHIEF_HASH_FILE"
  chief_restart
  echo "-- Dockerfile.chief pin ($newref changed the tracked file; commit the re-pin)"
  echo "-- live again - verify the checkout followed the pin: bin/chief.sh status (the ref-drift probe must be green)"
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

chief_toolchain_probe() {
  CHIEF_CONTAINER="$CHIEF_CONTAINER" CHIEF_STATUS_SLA_MS="$CHIEF_STATUS_SLA_MS" \
    node --input-type=module -e '
      const { execFileSync } = await import("node:child_process");
      const write = (o) => process.stdout.write(JSON.stringify(o));
      const check = "while read -r name version; do command -v \"$name\" >/dev/null 2>&1 || { echo \"MISSING $name\"; exit 1; }; \"$name\" --version >/dev/null 2>&1 || { echo \"UNRUNNABLE $name\"; exit 1; }; done < /opt/chief-toolchain/manifest && echo TOOLCHAIN_OK";
      const sla = Number(process.env.CHIEF_STATUS_SLA_MS) || 3000;
      try {
        const out = execFileSync("docker", ["exec", process.env.CHIEF_CONTAINER, "sh", "-c", check], { timeout: sla * 4, encoding: "utf8" });
        if (/TOOLCHAIN_OK/.test(out)) write({ ok: true, reason: "" });
        else write({ ok: false, reason: "toolchain: manifest check produced no verdict" });
      } catch (e) {
        const msg = String(e?.stdout || e?.stderr || e?.message || e);
        const named = /(?:MISSING|UNRUNNABLE) (\S+)/.exec(msg);
        if (named) write({ ok: false, reason: "toolchain: " + named[1] + " missing or unrunnable in the container — edit the pin in Dockerfile.chief and run bin/chief.sh restart" });
        else if (/manifest|no such file|not found/i.test(msg)) write({ ok: false, reason: "toolchain: /opt/chief-toolchain/manifest unreadable in the container — image predates the tool manifest? run bin/chief.sh restart" });
        else if (/timed out|ETIMEDOUT/i.test(msg)) write({ ok: false, reason: "toolchain probe timed out (container wedged?)" });
        else write({ ok: false, reason: "toolchain probe failed: " + msg.slice(0, 120) });
      }
    ' 2>/dev/null || true
}

chief_ref_drift_probe() {
  CHIEF_CONTAINER="$CHIEF_CONTAINER" CHIEF_FM_HOME="$CHIEF_FM_HOME" CHIEF_STATUS_SLA_MS="$CHIEF_STATUS_SLA_MS" \
    node --input-type=module -e '
      const { execFileSync } = await import("node:child_process");
      const write = (o) => process.stdout.write(JSON.stringify(o));
      const sla = Number(process.env.CHIEF_STATUS_SLA_MS) || 3000;
      const container = process.env.CHIEF_CONTAINER;
      const fmHome = process.env.CHIEF_FM_HOME || "/home/chief";
      const label = "chief.firstmate-ref";
      const shaOk = (s) => /^[0-9a-f]{40}$/.test(s) || /^[0-9a-f]{64}$/.test(s);
      const short = (s) => String(s).slice(0, 7);
      try {
        const imgId = execFileSync("docker", ["container", "inspect", "-f", "{{.Image}}", container], { timeout: sla, encoding: "utf8" }).trim();
        let pin = "";
        try {
          pin = execFileSync("docker", ["image", "inspect", "--format", `{{index .Config.Labels "${label}"}}`, imgId], { timeout: sla, encoding: "utf8" }).trim();
        } catch (e) {
          write({ ok: false, reason: `ref-drift: the running image ${short(imgId.replace(/^sha256:/, ""))} is unreadable (${String(e?.message || e).slice(0, 80)})` });
          process.exit(0);
        }
        if (!shaOk(pin)) {
          write({ ok: false, reason: `ref-drift: the running image carries no ${label} pin - it predates the checkout reconcile; rebuild via bin/chief.sh update` });
          process.exit(0);
        }
        let out = "";
        try {
          out = execFileSync("docker", ["exec", container, "sh", "-c", `cd ${fmHome}/firstmate || exit 3; git -c safe.directory=${fmHome}/firstmate rev-parse HEAD || exit 4; git -c safe.directory=${fmHome}/firstmate status --porcelain | head -n 1`], { timeout: sla * 4, encoding: "utf8" });
        } catch (e) {
          const msg = String(e?.stdout || e?.stderr || e?.message || e);
          if (/timed out|ETIMEDOUT/i.test(msg)) write({ ok: false, reason: "ref-drift probe timed out (container wedged?)" });
          else write({ ok: false, reason: `ref-drift: the firstmate checkout is unreadable in the container (${msg.slice(0, 100).trim()})` });
          process.exit(0);
        }
        const lines = out.trim().split("\n").filter((l) => l.trim());
        const head = (lines[0] || "").trim();
        if (!shaOk(head)) {
          write({ ok: false, reason: `ref-drift: the firstmate checkout has no readable HEAD (${(lines[0] || "empty").slice(0, 60)})` });
          process.exit(0);
        }
        const dirty = lines.length > 1;
        if (head !== pin) {
          const why = dirty ? "uncommitted local work preserved" : "clean checkout the reconcile preserved (non-ancestor history)";
          write({ ok: false, head, pin, reason: `ref-drift: checkout ${short(head)} != image pin ${short(pin)} (${why}); explicit override: bin/chief.sh start --force-reseed` });
          process.exit(0);
        }
        if (dirty) {
          write({ ok: false, head, pin, reason: `ref-drift: the checkout is at the pin ${short(pin)} but carries uncommitted local work - preserved; explicit override: bin/chief.sh start --force-reseed` });
          process.exit(0);
        }
        write({ ok: true, reason: "", head, pin });
      } catch (e) {
        const msg = String(e?.stdout || e?.stderr || e?.message || e);
        if (/timed out|ETIMEDOUT/i.test(msg)) write({ ok: false, reason: "ref-drift probe timed out (container wedged?)" });
        else write({ ok: false, reason: "ref-drift probe failed: " + msg.slice(0, 120) });
      }
    ' 2>/dev/null || true
}

chief_status() {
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
      proxy_ok=1
    else
      proxy_ok=0
    fi
  else
    proxy_ok=0
  fi

  local port="" probe_json="" probe_token=""
  if [[ $proxy_ok -eq 1 && -f $chief_proxy_portfile && -f $chief_proxy_tokenfile ]] \
    && port="$(cat "$chief_proxy_portfile")" \
    && probe_token="$(head -n 1 "$chief_proxy_tokenfile")" \
    && [[ $probe_token =~ ^[0-9a-f]{64}$ ]] \
    && command -v node >/dev/null 2>&1; then
    probe_json="$(CHIEF_PROBE_TOKEN="$probe_token" CHIEF_PROXY_MODULE="$CHIEF_PROXY_MODULE" CHIEF_STATUS_SLA_MS="$CHIEF_STATUS_SLA_MS" \
      CHIEF_BIND_HOST="${CHIEF_BIND_HOST:-}" \
      node --input-type=module -e '
        const { chiefProbe } = await import("file://" + process.env.CHIEF_PROXY_MODULE);
        const r = await chiefProbe({ port: Number(process.argv[1]), token: process.env.CHIEF_PROBE_TOKEN || "", slaMs: Number(process.env.CHIEF_STATUS_SLA_MS) || 3000, host: process.env.CHIEF_BIND_HOST || "127.0.0.1" });
        process.stdout.write(JSON.stringify(r));
      ' "$port" 2>/dev/null || true)"
    [[ $probe_json == *'"ok":true'* ]] && channel_ok=1 || channel_ok=0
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

  if [[ $container_state == "running" ]] && [[ $(chief_tailnet_probe) == *'"ok":true'* ]]; then
    tailnet_ok=1
  else
    tailnet_ok=0
  fi

  local toolchain_ok=0 toolchain_json="" toolchain_reason=""
  if [[ $container_state == "running" ]]; then
    toolchain_json="$(chief_toolchain_probe)"
    if [[ $toolchain_json == *'"ok":true'* ]]; then
      toolchain_ok=1
    else
      toolchain_reason="$(printf '%s\n' "$toolchain_json" | sed -nE 's/.*"reason":"([^"]*)".*/\1/p')"
    fi
  fi

  local drift_ok=0 drift_json="" drift_reason="" drift_head=""
  if [[ $container_state == "running" ]]; then
    drift_json="$(chief_ref_drift_probe)"
    if [[ $drift_json == *'"ok":true'* ]]; then
      drift_ok=1
      drift_head="$(printf '%s\n' "$drift_json" | sed -nE 's/.*"head":"([0-9a-f]+)".*/\1/p')"
    else
      drift_reason="$(printf '%s\n' "$drift_json" | sed -nE 's/.*"reason":"([^"]*)".*/\1/p')"
    fi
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
  if [[ $toolchain_ok -eq 1 ]]; then
    :
  else
    failures+=" toolchain"
    [[ -z $toolchain_reason ]] || failures+=" ($toolchain_reason)"
  fi
  if [[ $drift_ok -eq 1 ]]; then
    :
  else
    failures+=" ref-drift"
    [[ -z $drift_reason ]] || failures+=" ($drift_reason)"
  fi
  if [[ -n $failures ]]; then
    printf '%s\n' "chief status: DEGRADED (failed probes:$failures — process-alive ≠ channel-alive)"
    return 1
  fi
  printf '%s\n' "chief status: UP (container running, proxy alive, channel within ${CHIEF_STATUS_SLA_MS}ms SLA, audit continuous, tailnet joined, toolchain verified, firstmate checkout ${drift_head:-unknown} == image pin)"
  return 0
}

chief_mandate_rpc() {
  [[ -f $chief_proxy_portfile ]] || chief_die "no proxy port on record — 'bin/chief.sh start' first."
  [[ -f $chief_proxy_tokenfile ]] || chief_die "no chief token on record — 'bin/chief.sh start' first (the proxy re-keys on start)."
  local port method params
  port="$(head -n 1 "$chief_proxy_portfile")"
  method="$1"; params="${2:-{}}"
  CHIEF_PROXY_PORT="$port" CHIEF_TOKEN="$(head -n 1 "$chief_proxy_tokenfile")" node -e '
const net = require("node:net");
const [port, token, method, params] = [process.env.CHIEF_PROXY_PORT, process.env.CHIEF_TOKEN, process.argv[1], process.argv[2] ?? "{}"];
const sock = net.connect({ host: "127.0.0.1", port: Number(port) });
let buf = "";
const send = (o) => sock.write(JSON.stringify(o) + "\n");
sock.on("connect", () => send({ id: "h", method: "broker.hello", params: { token } }));
sock.on("data", (d) => {
  buf += d.toString();
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    if (frame.id === "h") {
      if (frame.error) { process.stderr.write("hello refused: " + (frame.error.code ?? "?") + "\n"); process.exit(1); }
      send({ id: "m", method, params: JSON.parse(params) });
    } else if (frame.id === "m") {
      process.stdout.write(JSON.stringify(frame.error ? { error: frame.error.code } : frame.result) + "\n");
      process.exit(frame.error ? 1 : 0);
    }
  }
});
sock.on("error", (e) => { process.stderr.write("cannot reach the proxy: " + e.message + "\n"); process.exit(1); });
setTimeout(() => { process.stderr.write("proxy rpc timed out\n"); process.exit(1); }, 5000).unref();
' "$method" "$params"
}

chief_mandate() {
  local sub="${1:-}"
  case "$sub" in
    list)
      chief_mandate_rpc "chief.mandate.list" "{}"
      ;;
    revoke)
      shift || true
      local id="${1:-}"
      [[ -n $id ]] || chief_die "usage: bin/chief.sh mandate revoke <mandate_id> — revocation is the human's act and is dead at the proxy immediately."
      chief_mandate_rpc "chief.mandate.revoke" "{\"mandate_id\":\"$id\"}"
      chief_audit "mandate.revoke" "mandate:$id" "ALLOW"
      ;;
    status)
      local feed
      feed="$(chief_mandate_rpc "chief.feed" "{}")" || chief_die "the feed probe failed — the proxy is up but its ledger or channel is not healthy."
      printf '%s\n' "$feed"
      if printf '%s' "$feed" | grep -q '"ledger_ok":false'; then
        chief_die "mandate ledger FAILED CLOSED — commands are refused; inspect $chief_mandate_ledger and the proxy log."
      fi
      chief_info "mandate ledger healthy."
      ;;
    *)
      chief_die "usage: bin/chief.sh mandate [list|revoke <mandate_id>|status] — status is the ledger heartbeat; revoke is the human's act."
      ;;
  esac
}

chief_main() {
  local verb="${1:-}"
  [[ -n $verb ]] || { chief_usage; exit 1; }
  shift || true
  chief_force_reseed=0
  case "$verb" in
    start)   chief_start "$@" ;;
    stop)    chief_stop "$@" ;;
    status)  chief_status "$@" ;;
    restart) chief_restart "$@" ;;
    logs)    chief_logs "$@" ;;
    exec)    chief_exec "$@" ;;
    rpc)     chief_rpc "$@" ;;
    mandate) chief_mandate "$@" ;;
    prompt)  chief_prompt "$@" ;;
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
  bin/chief.sh status     the heartbeat: container, proxy process, report channel SLA, audit health, tailnet, toolchain, firstmate ref-drift
  bin/chief.sh restart    stop + start (re-keys the scoped token)
  bin/chief.sh logs       container logs + proxy log tail
  bin/chief.sh exec CMD…  debug inside the running chief (defaults to a shell)
  bin/chief.sh rpc        attach a JSONL rpc client to the chief's pi (raw pipe; frames in, records out)
  bin/chief.sh prompt MSG one-shot prompt: events stream to stdout, the reply prints after agent_settled
  bin/chief.sh mandate list        list the proxy's adopted mandates (feed-backed)
  bin/chief.sh mandate revoke ID   the human's act — revocation is dead at the proxy immediately
  bin/chief.sh mandate status      ledger heartbeat: DEGRADES if the ledger failed closed
  bin/chief.sh update     re-pin the firstmate ref (arg = new ref), rebuild, restart

  start/update accept --force-reseed: re-seed the volume's firstmate checkout from
  the image even over preserved local work (destructive to that work; without it
  the start reconcile preserves dirty/non-ancestor checkouts and status DEGRADES).

Manual start only (D1): after a crash or colima reboot the Chief stays down
until you run `start` again. `status` failing probes name themselves; the
audit log (.sandcastle/logs/chief-audit.log) is the only evidence of what
the Chief did (D3).
USAGE
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  chief_main "$@"
fi
