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
