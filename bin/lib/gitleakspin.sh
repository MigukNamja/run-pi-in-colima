source "${BASH_SOURCE[0]%/*}/boundedrun.sh" || return 1

GITLEAKS_VERSION=8.30.1
GITLEAKS_SHA256_X64=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
GITLEAKS_SHA256_ARM64=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080

gitleakspin_cache_file() {
  printf '%s' "${GITLEAKS_PIN_CACHE:-.sandcastle/.gitleaks-release-check}"
}

gitleakspin_read_field() {
  local v
  v="$(sed -n "s/^$1=//p" "$2" 2>/dev/null | tail -n 1)"
  printf '%s' "$v"
  return 0
}

gitleakspin_write_cache() {
  local cache="$1" attempt="$2" latest="$3" tmp
  mkdir -p "$(dirname "$cache")" 2>/dev/null || return 1
  tmp="${cache}.tmp.$$.${BASHPID:-0}"
  printf 'attempt=%s\n' "$attempt" > "$tmp" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
  if [[ -n "$latest" ]]; then
    printf 'latest=%s\n' "$latest" >> "$tmp" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
  fi
  mv -f "$tmp" "$cache" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
  return 0
}

gitleakspin_fetch_body() {
  local out tmo
  tmo="${GITLEAKS_PIN_FETCH_TIMEOUT:-8}"
  case "$tmo" in ''|*[!0-9]*) tmo=8 ;; esac
  out="$(mktemp "${TMPDIR:-/tmp}/gitleakspin.XXXXXX")" || return 1
  if command -v gh >/dev/null 2>&1 && bounded_run "$out" "$tmo" gh auth status; then
    bounded_run "$out" "$tmo" \
      gh api repos/gitleaks/gitleaks/releases/latest --jq .tag_name
  elif command -v curl >/dev/null 2>&1; then
    bounded_run "$out" "$tmo" \
      curl -fsS --connect-timeout 3 --max-time 5 https://api.github.com/repos/gitleaks/gitleaks/releases/latest
  else
    rm -f "$out" 2>/dev/null
    return 1
  fi || { rm -f "$out" 2>/dev/null; return 1; }
  cat "$out" 2>/dev/null
  rm -f "$out" 2>/dev/null
}

gitleakspin_parse_tag() {
  local body tag
  body="$(cat)"
  case "$body" in
    *tag_name*)
      tag="$(printf '%s\n' "$body" | sed -n 's/.*"tag_name"[^"]*"\([^"]*\)".*/\1/p' | tail -n 1)"
      ;;
    v[0-9]*)
      tag="$(printf '%s\n' "$body" | head -n 1)"
      ;;
    *)
      return 1
      ;;
  esac
  [[ -n "$tag" ]] || return 1
  printf '%s\n' "$tag"
}

gitleakspin_fetch_tag() {
  local body
  body="$(gitleakspin_fetch_body)" || return 1
  printf '%s\n' "$body" | gitleakspin_parse_tag
}

gitleakspin_notice() {
  local cache latest
  cache="$(gitleakspin_cache_file)"
  [[ -f "$cache" ]] || return 0
  latest="$(gitleakspin_read_field latest "$cache")"
  [[ -n "$latest" ]] || return 0
  if [[ "$latest" = "v$GITLEAKS_VERSION" ]]; then
    return 0
  fi
  printf '%s\n' "gitleaks: pinned v$GITLEAKS_VERSION, latest $latest — bump every pin site guards/gitleakspinparity.test.mjs checks (bin/lib/gitleakspin.sh, bin/lib/image/imagebuild.sh, bin/lib/slice/tpl/Dockerfile.afk.tpl, bin/lib/slice/tpl/gitleaks.tpl, .githooks/pre-commit, harness/fixtures/templates/Dockerfile.afk.golden, harness/fixtures/templates/Dockerfile.golden) — or await the single-owner refactor #2258"
  return 0
}

gitleakspin_int_or() {
  case "$1" in
    ''|*[!0-9]*) printf '%s' "$2" ;;
    *) printf '%s' "$1" ;;
  esac
}

gitleakspin_attempt_due() {
  local attempt
  attempt="$(gitleakspin_int_or "$(gitleakspin_read_field attempt "$1")" 0)"
  (( $2 - attempt >= $3 ))
}

gitleakspin_lock_clear() {
  local lock="$1" lts
  [[ -d "$lock" ]] || return 0
  lts="$(cat "$lock/ts" 2>/dev/null)"
  case "$lts" in
    ''|*[!0-9]*) gitleakspin_attempt_due "$2" "$3" "$4" || return 1 ;;
    *) (( $3 - lts >= 60 )) || return 1 ;;
  esac
  rm -rf "$lock" 2>/dev/null
}

gitleakspin_claim_lock() {
  local cache="$1" lock="$2" now="$3" ttl="$4"
  gitleakspin_attempt_due "$cache" "$now" "$ttl" || return 1
  gitleakspin_lock_clear "$lock" "$cache" "$now" "$ttl" || return 1
  mkdir -p "$(dirname "$cache")" 2>/dev/null || return 1
  gitleakspin_write_cache "$cache" "$now" "$(gitleakspin_read_field latest "$cache")" 2>/dev/null || return 1
  mkdir "$lock" 2>/dev/null || return 1
  if ! printf '%s\n' "$now" > "$lock/ts" 2>/dev/null; then
    rm -rf "$lock" 2>/dev/null
    return 1
  fi
  return 0
}

gitleakspin_refresh() {
  local cache lock now ttl latest prev
  [[ "${GITLEAKS_PIN_ALLOW_FETCH:-}" = 1 ]] || return 0
  cache="$(gitleakspin_cache_file)"
  lock="${cache}.lock"
  now="$(date +%s 2>/dev/null)" || return 0
  now="$(gitleakspin_int_or "$now" 0)"
  (( now > 0 )) || return 0
  ttl="$(gitleakspin_int_or "${GITLEAKS_PIN_TTL_SECONDS:-86400}" 86400)"
  gitleakspin_claim_lock "$cache" "$lock" "$now" "$ttl" || return 0
  prev="$(gitleakspin_read_field latest "$cache")"
  gitleakspin_write_cache "$cache" "$now" "$prev" \
    || { rm -rf "$lock" 2>/dev/null; return 0; }
  latest="$(gitleakspin_fetch_tag)" \
    || { rm -rf "$lock" 2>/dev/null; return 0; }
  if ! gitleakspin_write_cache "$cache" "$now" "$latest"; then
    printf 'gitleaks: the release cache at %s did not take the fetched tag — the next run re-fetches\n' "$cache" >&2
  fi
  rm -rf "$lock" 2>/dev/null \
    || printf 'gitleaks: the release lock %s could not be removed — the next run waits out its TTL\n' "$lock" >&2
  return 0
}

gitleakspin_report_sync() {
  GITLEAKS_PIN_ALLOW_FETCH=1 gitleakspin_refresh || return 0
  gitleakspin_notice || return 0
  return 0
}
