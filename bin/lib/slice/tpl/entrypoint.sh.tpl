#!/bin/sh
set -eu

mkdir -p __SEAM_SANDBOX_HOME__/__SEAM_PI_CONFIG_TAIL__
if [ -f __SEAM_CONFIG_STAGE__/models.json ]; then
  cp -f __SEAM_CONFIG_STAGE__/models.json __SEAM_SANDBOX_HOME__/__SEAM_PI_CONFIG_TAIL__/models.json
  chmod 444 __SEAM_SANDBOX_HOME__/__SEAM_PI_CONFIG_TAIL__/models.json
fi
if [ -f __SEAM_WORKSPACE__/__SEAM_ADVISOR_PICK_REL__ ]; then
  cp -f __SEAM_WORKSPACE__/__SEAM_ADVISOR_PICK_REL__ __SEAM_SANDBOX_HOME__/__SEAM_PI_CONFIG_TAIL__/advisor.json
elif [ -f __SEAM_CONFIG_STAGE__/advisor.json ]; then
  cp -f __SEAM_CONFIG_STAGE__/advisor.json __SEAM_SANDBOX_HOME__/__SEAM_PI_CONFIG_TAIL__/advisor.json
fi

if command -v tmux >/dev/null 2>&1 && [ ! -f /home/agent/.tmux.conf ]; then
  printf '%s\n' \
    '# pi sandbox tmux config (#234, #240, #241, #243) — written by the image entrypoint; safe to edit in-container' \
    'set -g extended-keys on' \
    'set -g extended-keys-format csi-u' \
    'set -g mouse off' \
    'set -sg escape-time 0' \
    'set -g focus-events on' \
    'set -g status off' \
    'setw -g window-size largest' \
    'set -as terminal-features ",*:RGB"' \
    'set -as terminal-features ",xterm*:extkeys"' \
    'set -as terminal-features ",*:utf8"' \
    'set -g set-titles on' \
    'set -g set-titles-string "#T"' \
    'set -s set-clipboard on' \
    > /home/agent/.tmux.conf
fi

export PI_CLIPBOARD_OSC52=1

ts_name_label() {
  printf '%s' "${1:-}" \
    | LC_ALL=C tr '[:upper:]' '[:lower:]' \
    | LC_ALL=C sed -e 's/[^a-z0-9]\{1,\}/-/g' -e 's/^-*//' -e 's/-*$//' \
    | LC_ALL=C cut -c1-4 \
    | LC_ALL=C sed -e 's/-$//'
}
TS_DIR="${TS_DIR:-/home/agent/.tailscale}"
TS_STATUS_FILE=__SEAM_WORKSPACE__/.sandcastle/logs/tailscale-status
ts_status() {
  mkdir -p "$(dirname "$TS_STATUS_FILE")" 2>/dev/null || return 0
  printf "%s\n" "$1" > "$TS_STATUS_FILE" 2>/dev/null || return 0
}
TS_KEY="${TAILSCALE_AUTHKEY:-}"
unset TAILSCALE_AUTHKEY
if [ -n "$TS_KEY" ] && command -v tailscaled >/dev/null 2>&1; then
  (
    case "$TS_KEY" in
      PASTE_*) ts_status "degraded: TAILSCALE_AUTHKEY is still a placeholder — add a real TAILSCALE_AUTHKEY=<key> line to the store's forwards.env on the host (~/.sandcastle-secrets/forwards.env, 0600), then relaunch bin/tui.sh"; exit 0 ;;
    esac
    ts_status pending
    TS_LABEL="$(ts_name_label "${TUI_NAME:-}")"
    if [ -n "$TS_LABEL" ]; then
      TS_HOSTNAME="pi-tui-${TS_LABEL}-$(hostname)"
    else
      TS_HOSTNAME="pi-tui-$(hostname)"
    fi
    if ts-trial start; then
      TS_KEY_FILE="$TS_DIR/authkey"
      trap 'rm -f "$TS_KEY_FILE"' EXIT
      (umask 077; printf "%s" "$TS_KEY" > "$TS_KEY_FILE")
      unset TS_KEY
      up_ok=""
      i=0
      while [ "$i" -lt 5 ]; do
        i=$((i + 1))
        if timeout 15 tailscale --socket "$TS_DIR/tailscaled.sock" up --authkey="file:$TS_KEY_FILE" --hostname="$TS_HOSTNAME" --accept-dns=false --ssh >"$TS_DIR/up.log" 2>&1; then
          up_ok=1
          break
        fi
        if [ "$i" -lt 5 ]; then sleep 2; fi
      done
      rm -f "$TS_KEY_FILE"
      if [ -n "$up_ok" ]; then
        ts_status ok
      else
        ts_status "degraded: tailscale up failed after 5 attempts — $(tail -n 1 "$TS_DIR/up.log" 2>/dev/null | cut -c1-160) (full log: $TS_DIR/up.log)"
      fi
    else
      ts_status "degraded: tailscaled failed to start — see $TS_DIR/tailscaled.log"
    fi
    exit 0
  ) || true
fi
unset TS_KEY

unset ESBUILD_BINARY_PATH
ESBUILD_ARCH="$(uname -m 2>/dev/null)" || ESBUILD_ARCH=""
case "$ESBUILD_ARCH" in
  aarch64|arm64) ESBUILD_ARCH=arm64 ;;
  x86_64|amd64|x64) ESBUILD_ARCH=x64 ;;
  *) ESBUILD_ARCH="" ;;
esac
ESBUILD_VER=""
if [ -n "$ESBUILD_ARCH" ] && command -v node >/dev/null 2>&1 && [ -f __SEAM_WORKSPACE__/node_modules/esbuild/package.json ]; then
  ESBUILD_VER="$(node -e 'process.stdout.write(String(require(process.argv[1]).version||""))' __SEAM_WORKSPACE__/node_modules/esbuild/package.json 2>/dev/null)" || ESBUILD_VER=""
fi
case "$ESBUILD_VER" in
  [0-9]*.[0-9]*.[0-9]*) : ;;
  *) ESBUILD_VER="" ;;
esac
if [ -n "$ESBUILD_VER" ]; then
  ESBUILD_BIN="__SEAM_WORKSPACE__/.sandcastle/esbuild-cache/$ESBUILD_VER/linux-$ESBUILD_ARCH/bin/esbuild"
  [ -x "$ESBUILD_BIN" ] || ESBUILD_BIN="__SEAM_WORKSPACE__/node_modules/@esbuild/linux-$ESBUILD_ARCH/bin/esbuild"
  if [ "$(uname -s 2>/dev/null)" = Linux ] && [ -x "$ESBUILD_BIN" ] && [ "$(od -An -v -tx1 -N4 "$ESBUILD_BIN" 2>/dev/null | tr -d ' \n')" = 7f454c46 ]; then
    export ESBUILD_BINARY_PATH="$ESBUILD_BIN"
  fi
fi
unset ESBUILD_ARCH ESBUILD_VER ESBUILD_BIN

exec "$@"
