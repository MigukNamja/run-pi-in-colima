#!/bin/sh
# ts-trial - Tailscale control for the sandcastle sandbox (issue #219).
# The daemon runs UNPRIVILEGED in userspace networking mode: no /dev/net/tun,
# no root, no kernel TUN device. SOCKS5 and HTTP proxy both listen on
# localhost:1055 - point clients at them for tailnet access:
#   curl -x socks5h://127.0.0.1:1055 https://<peer>  (MagicDNS resolves)
#   HTTPS_PROXY=http://127.0.0.1:1055                (proxy-aware tools)
# There is no 100.x interface in the sandbox; from the HOST use your own
# machine-wide Tailscale (see README, Tailscale in the interactive sandbox).
# start is pidfile-guarded: a second ts-trial start never forks a second
# tailscaled - the entrypoint wrapper relies on this (issue #219, D4).
TS_DIR="${TS_DIR:-/home/agent/.tailscale}"
PIDF="$TS_DIR/tailscaled.pid"
SOCK="$TS_DIR/tailscaled.sock"
LOG="$TS_DIR/tailscaled.log"
UPLOG="$TS_DIR/up.log"

alive() {
  [ -f "$PIDF" ] || return 1
  p="$(cat "$PIDF" 2>/dev/null)" || return 1
  kill -0 "$p" 2>/dev/null || return 1
  [ "$(cat "/proc/$p/comm" 2>/dev/null)" = "tailscaled" ] || return 1
  # A zombie is DEAD (#225): on a PID 1 that never reaps (the pre-#225 CMD
  # was sleep) a killed daemon lingers as a Z entry that kill -0 accepts -
  # every graceful wait burned its full loop (measured 5.2s vs 0.2s live)
  # and a start after a daemon crash false-positived "already running".
  # Cutting at the first ")" is safe: the comm check above pinned the name.
  [ "$(sed -n "s/^[^)]*) \\([A-Za-z]\\).*/\\1/p" "/proc/$p/stat" 2>/dev/null)" != "Z" ]
}

wait_socket() {
  i=0
  while [ "$i" -lt 50 ]; do
    [ -S "$SOCK" ] && return 0
    i=$((i + 1)); sleep 0.2
  done
  return 1
}

start() {
  if alive; then
    echo "tailscaled already running (pid $(cat "$PIDF"), socket $SOCK)"
    return 0
  fi
  mkdir -p "$TS_DIR" || return 1
  chmod 700 "$TS_DIR" 2>/dev/null || true
  rm -f "$PIDF"
  tailscaled --tun=userspace-networking \
    --socks5-server=localhost:1055 \
    --outbound-http-proxy-listen=localhost:1055 \
    --statedir="$TS_DIR" --socket="$SOCK" >>"$LOG" 2>&1 &
  echo $! > "$PIDF"
  if wait_socket; then
    echo "tailscaled up (pid $(cat "$PIDF"), socket $SOCK)"
    return 0
  fi
  echo "tailscaled failed to start - see $LOG" >&2
  return 1
}

stop() {
  if alive; then
    kill "$(cat "$PIDF")" 2>/dev/null || true
    i=0
    while alive && [ "$i" -lt 25 ]; do
      i=$((i + 1)); sleep 0.2
    done
  fi
  rm -f "$PIDF" "$SOCK"
  echo "tailscaled stopped"
}

status() {
  if ! alive; then
    echo "tailscaled: not running (no live pidfile at $PIDF)"
    return 1
  fi
  echo "tailscaled: running (pid $(cat "$PIDF"))"
  tailscale --socket "$SOCK" status || true
}

socks() {
  echo "export HTTPS_PROXY=http://127.0.0.1:1055"
  echo "export HTTP_PROXY=http://127.0.0.1:1055"
  echo "export ALL_PROXY=socks5h://127.0.0.1:1055"
}

teardown() {
  if alive || [ -S "$SOCK" ]; then
    tailscale --socket "$SOCK" logout >/dev/null 2>&1 || true
  fi
  stop
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  status) status ;;
  ip) exec tailscale --socket "$SOCK" ip -4 ;;
  socks) socks ;;
  teardown) teardown ;;
  *) echo "usage: ts-trial {start|stop|status|ip|socks|teardown}" >&2; exit 2 ;;
esac
