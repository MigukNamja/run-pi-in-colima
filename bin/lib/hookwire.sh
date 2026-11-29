hookwire_wire() {
  local root="$1"
  [[ -d "$root/.githooks" ]] || return 0
  git -C "$root" config core.hooksPath .githooks
}

hookwire_wired() {
  local root="$1" got
  got="$(git -C "$root" rev-parse --git-path hooks 2>/dev/null)" || return 1
  [[ "$(cd "$root" && cd "$got" 2>/dev/null && pwd -P)" == "$(cd "$root/.githooks" 2>/dev/null && pwd -P)" ]]
}

hookwire_ensure() {
  hookwire_wire "$1"
  [[ ! -d "$1/.githooks" ]] || hookwire_wired "$1" || { echo "core.hooksPath does not resolve to .githooks in $1 — run: git config core.hooksPath .githooks" >&2; return 1; }
}

hookwire_report() {
  if hookwire_wired "$1"; then
    printf '%s\n' "AFK doctor: OK — core.hooksPath resolves to .githooks, so pre-push runs."
    return 0
  fi
  printf '%s\n' "AFK doctor: UNWIRED — core.hooksPath does not resolve to .githooks here, so no .githooks hook (pre-commit, pre-push) runs and pushes go ungated; run: git config core.hooksPath .githooks"
  return 1
}
