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
