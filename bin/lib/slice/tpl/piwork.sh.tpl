#!/bin/sh
# pi-work - SSH-shell entry to pi with the TUI launcher environment (#220).
# Phase B: tmux live-attach - one shared session; detach does not kill the TUI.
# Dedicated -L socket (#223): servers on it are created only by pi-work,
# (after the unset), so a stray default-socket server can never
# shadow this session or defeat the key-rotation remedy:
#   tmux -L pi-work kill-session -t pi-work
if [ -r __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ ] && grep -Eq "\"apiKey\": *\"no key required\"" __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ 2>/dev/null; then
  unset __PROVIDER_KEY_NAMES__
elif [ -r __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ ] && grep -Eq "\\\"apiKey\\\": *\\\"\\\$" __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ 2>/dev/null; then
  :
else
  echo "pi-work: __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ is unreadable or neither proxy-shaped nor a variable-ref models file — cannot confirm the credential-proxy shape; provider-key names left as-is (re-provision or run bin/migrate-proxy-stage1.sh)" >&2
fi
export PI_CODING_AGENT_SESSION_DIR=__SEAM_WORKSPACE__/__SEAM_SESSIONS_REL__
export TERM="${TERM:-xterm-256color}"
cd __SEAM_WORKSPACE__ || exit 1
if [ -n "${TMUX:-}" ]; then
  exec pi "$@"
fi
exec tmux -L pi-work -u new-session -A -s pi-work pi "$@"
