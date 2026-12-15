REPO_LOCATION_KEYS_FILE="$(cd "${BASH_SOURCE[0]%/*}" && pwd)/repo-location.txt"
REPO_LOCATION_SCRUB=()

repo_location_scrub() {
  local key found=0
  if [ ! -r "$REPO_LOCATION_KEYS_FILE" ]; then
    printf '%s is missing or unreadable, so the repository a hook handed this run cannot be stripped from what it runs\n' "$REPO_LOCATION_KEYS_FILE" >&2
    return 1
  fi
  while IFS= read -r key || [ -n "$key" ]; do
    key="${key%$'\r'}"
    [ -n "$key" ] || continue
    REPO_LOCATION_SCRUB+=(-u "$key")
    unset "$key"
    found=1
  done < "$REPO_LOCATION_KEYS_FILE"
  if [ "$found" -eq 0 ]; then
    printf '%s names no git location key, so a scrub built from it is a scrub of nothing\n' "$REPO_LOCATION_KEYS_FILE" >&2
    return 1
  fi
  return 0
}

node_test_without_repo() {
  if [ "${#REPO_LOCATION_SCRUB[@]}" -eq 0 ]; then
    repo_location_scrub || return 2
  fi
  env "${REPO_LOCATION_SCRUB[@]}" "$@"
}

bash_at_least_42() {
  local v="$1" major minor
  major="${v%%.*}"
  minor="${v#*.}"
  case "$major" in ''|*[!0-9]*) return 1 ;; esac
  case "$minor" in ''|*[!0-9]*) minor=0 ;; esac
  [ "$major" -gt 4 ] || { [ "$major" -eq 4 ] && [ "$minor" -ge 2 ]; }
}

suite_bash_candidate() {
  local c="$1" v
  case "$c" in
    */*) [ -x "$c" ] || return 1 ;;
  esac
  v="$("$c" -c 'printf %s "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"' 2>/dev/null)" || return 1
  bash_at_least_42 "$v" || return 1
  printf '%s\n' "$c"
}

find_suite_bash() {
  local c
  if [ -n "${VERIFY_SUITE_BASH:-}" ]; then
    [ -x "$VERIFY_SUITE_BASH" ] || return 1
    suite_bash_candidate "$VERIFY_SUITE_BASH" || return 1
    return 0
  fi
  for c in "${BASHCOV_BASH:-}" /opt/homebrew/bin/bash /usr/local/bin/bash bash; do
    [ -n "$c" ] || continue
    suite_bash_candidate "$c" && return 0
  done
  return 1
}

find_gitleaks() {
  if command -v gitleaks >/dev/null 2>&1; then command -v gitleaks; return 0; fi
  if [ -x "$HOME/.local/bin/gitleaks" ]; then printf '%s\n' "$HOME/.local/bin/gitleaks"; return 0; fi
  return 1
}

find_zanity() {
  if command -v zanity >/dev/null 2>&1; then command -v zanity; return 0; fi
  if [ -x "$HOME/.local/bin/zanity" ]; then printf '%s\n' "$HOME/.local/bin/zanity"; return 0; fi
  return 1
}

find_repowise() {
  if [ -n "${REPOWISE_BIN:-}" ]; then
    if [ -x "$REPOWISE_BIN" ]; then printf '%s\n' "$REPOWISE_BIN"; return 0; fi
    return 1
  fi
  if command -v repowise >/dev/null 2>&1; then command -v repowise; return 0; fi
  if [ -x "$HOME/.local/repowise-venv/bin/repowise" ]; then printf '%s\n' "$HOME/.local/repowise-venv/bin/repowise"; return 0; fi
  return 1
}
