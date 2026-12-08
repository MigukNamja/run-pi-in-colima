#!/usr/bin/env bash
state_dir() {
  local root
  root="${CEZ_CLAIM_ROOT:-}"
  [ -n "$root" ] || root="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)/.." || return 1
  printf '%s/.ai/cezar' "$root"
}
