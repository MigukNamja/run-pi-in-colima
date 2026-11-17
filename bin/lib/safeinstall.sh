#!/usr/bin/env bash
source "$(dirname "${BASH_SOURCE[0]}")/platform.sh"
source "$(dirname "${BASH_SOURCE[0]}")/nodedeps.sh"

si_ensure_container() {
  local cp
  [[ "$1" == host ]] || return 0
  cp="$(nd_container_platform)" || return 0
  [[ "$cp" == "$2" ]] && return 0
  nd_ensure node_modules "$cp" "$3" >/dev/null
}

si_npm() {
  local want="$1" rc=0 plat
  shift
  [[ $# -gt 0 ]] || si_die "si_npm: no npm arguments given."
  si_expect "$want" "npm $1"
  unset ESBUILD_BINARY_PATH
  command -v npm >/dev/null 2>&1 || si_die "npm $1: npm is not on PATH."
  npm "$@" || rc=$?
  [[ $rc -eq 0 ]] || return "$rc"
  [[ -d node_modules/esbuild ]] || return 0
  plat="$(si_platform)" || si_die "npm $1: cannot name this platform after the install."
  nd_ensure node_modules "$plat" "npm $1" >/dev/null || return 1
  si_ensure_container "$want" "$plat" "npm $1"
}

if [[ ${#BASH_SOURCE[@]} -eq 1 ]]; then
  set -euo pipefail
  si_npm "$@"
fi
