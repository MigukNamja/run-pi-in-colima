#!/usr/bin/env bash
set -euo pipefail

WP_HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
source "$WP_HERE/platform.sh"
source "$WP_HERE/nodedeps.sh"

wp_sha() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

wp_main_modules() {
  local common
  common="$(git rev-parse --path-format=absolute --git-common-dir)" || si_die "worktreeprovision: not inside a git worktree."
  printf '%s/node_modules' "$(dirname "$common")"
}

wp_allowed() {
  local p
  for p in "${WP_PLATFORMS[@]}"; do
    [[ "$p" == "$1" ]] && return 0
  done
  return 1
}

wp_copy_esbuild() {
  local src="$1" dst="$2" d
  mkdir -p "$dst/@esbuild"
  for d in "$src"/@esbuild/*; do
    [[ -e "$d" ]] || continue
    wp_allowed "$(basename "$d")" && cp -a "$d" "$dst/@esbuild/"
  done
  return 0
}

wp_copy_tree() {
  local src="$1" dst="$2" e name
  mkdir -p "$dst"
  for e in "$src"/* "$src"/.[!.]*; do
    [[ -e "$e" || -L "$e" ]] || continue
    name="$(basename "$e")"
    case "$name" in
      @esbuild) wp_copy_esbuild "$src" "$dst" ;;
      fsevents) [[ "${WP_PLATFORMS[0]}" == darwin-* ]] && cp -a "$e" "$dst/" ;;
      *) cp -a "$e" "$dst/" ;;
    esac
  done
  return 0
}

wp_prove() {
  local tmp="$1" host="${WP_PLATFORMS[0]}" p want got bin
  [[ -d "$tmp/esbuild" ]] || return 0
  for p in "${WP_PLATFORMS[@]}"; do
    [[ -d "$tmp/@esbuild/$p" ]] || continue
    si_binary_ok "$tmp/@esbuild/$p/bin/esbuild" "$p" || return 1
  done
  bin="$tmp/@esbuild/$host/bin/esbuild"
  [[ -f "$bin" ]] || { printf 'no @esbuild/%s in the source tree (only a foreign flavor, or none)' "$host" >&2; return 1; }
  want="$(nd_esbuild_version /nonexistent "$host")" || return 1
  got="$("$bin" --version 2>/dev/null | head -n 1)" || return 1
  [[ "${got#v}" == "$want" ]] || { printf 'esbuild --version is %s, package-lock.json pins %s' "$got" "$want" >&2; return 1; }
}

wp_platforms() {
  local host cp
  host="$(si_platform)" || si_die "worktreeprovision: unsupported platform."
  cp="$(nd_container_platform)" || cp="$host"
  WP_PLATFORMS=("$host")
  [[ "$cp" == "$host" ]] || WP_PLATFORMS+=("$cp")
}

wp_stamp_ok() {
  local nm="$1" want have=""
  want="$(wp_sha package-lock.json)"
  if [[ -f "$nm/.cezar-install-stamp" ]]; then have="$(<"$nm/.cezar-install-stamp")"; fi
  [[ "$want" == "$have" ]] || si_die "worktreeprovision: lockfile mismatch, worktree package-lock.json is $want but main's install stamp is ${have:-absent}; this ticket needs its own install."
}

wp_main() {
  local nm tmp
  nm="$(wp_main_modules)"
  [[ -f package-lock.json ]] || si_die "worktreeprovision: no package-lock.json in $PWD."
  [[ -d "$nm" ]] || si_die "worktreeprovision: the main tree has no node_modules at $nm."
  wp_platforms
  wp_stamp_ok "$nm"
  [[ ! -d node_modules ]] || { printf '%s\n' "worktreeprovision: node_modules already present, nothing to do."; return 0; }
  rm -rf "$PWD"/.node_modules.provision.*
  tmp="$(mktemp -d "$PWD/.node_modules.provision.XXXXXX")"
  WP_TMP="$tmp"; trap 'rm -rf "$WP_TMP"' EXIT
  wp_copy_tree "$nm" "$tmp/nm"
  wp_prove "$tmp/nm" || si_die "worktreeprovision: the copied binary failed proof for ${WP_PLATFORMS[*]}; nothing installed."
  mv "$tmp/nm" node_modules
  printf '%s\n' "worktreeprovision: node_modules copied from $nm for ${WP_PLATFORMS[*]}."
}

wp_main "$@"
