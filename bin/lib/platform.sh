#!/usr/bin/env bash

si_die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

si_os() {
  case "$(uname -s 2>/dev/null)" in
    Darwin) printf 'darwin' ;;
    Linux) printf 'linux' ;;
    *) return 1 ;;
  esac
}

si_arch() {
  case "$(uname -m 2>/dev/null)" in
    arm64|aarch64) printf 'arm64' ;;
    x86_64|amd64) printf 'x64' ;;
    *) return 1 ;;
  esac
}

si_platform() {
  local os arch
  os="$(si_os)" && arch="$(si_arch)" || return 1
  printf '%s-%s' "$os" "$arch"
}

si_expect() {
  local want="$1" ctx="${2:-install}" os
  os="$(si_os)" || si_die "${ctx}: unsupported operating system '$(uname -s 2>/dev/null)' — refusing to install or download anything."
  case "$want" in
    host) return 0 ;;
    darwin|linux) ;;
    *) si_die "${ctx}: the expected operating system must be host, darwin or linux, not '${want}'." ;;
  esac
  [[ "$os" == "$want" ]] || si_die "${ctx}: this step must run on ${want} but uname reports ${os} ($(uname -sm 2>/dev/null)) — refusing to install or download anything.
  A tree installed here would carry ${os} binaries for a ${want} reader. Run it on the ${want} side."
}

si_elf_id() {
  case "${1:36:2}" in
    b7) printf 'linux-arm64' ;;
    3e) printf 'linux-x64' ;;
    *) return 1 ;;
  esac
}

si_macho_id() {
  case "${1:8:8}" in
    0c000001) printf 'darwin-arm64' ;;
    07000001) printf 'darwin-x64' ;;
    *) return 1 ;;
  esac
}

si_binary_id() {
  local h
  [[ -f "$1" ]] || return 1
  h="$(od -An -v -tx1 -N20 "$1" 2>/dev/null | tr -d ' \n')" || return 1
  [[ ${#h} -eq 40 ]] || return 1
  case "${h:0:8}" in
    7f454c46) si_elf_id "$h" ;;
    cffaedfe) si_macho_id "$h" ;;
    cafebabe) printf 'darwin-universal' ;;
    *) return 1 ;;
  esac
}

si_binary_ok() {
  local id
  id="$(si_binary_id "$1")" || return 1
  [[ "$id" == "$2" || ( "$id" == darwin-universal && "$2" == darwin-* ) ]]
}

