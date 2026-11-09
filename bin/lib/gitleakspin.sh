GITLEAKS_VERSION=8.30.1
GITLEAKS_SHA256_X64=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
GITLEAKS_SHA256_ARM64=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080

gitleakspin_cache_file() {
  printf '%s' "${GITLEAKS_PIN_CACHE:-.sandcastle/.gitleaks-release-check}"
}

gitleakspin_read_field() {
  local v
  v="$(sed -n "s/^$1=//p" "$2" 2>/dev/null | tail -n 1)" || true
  printf '%s' "$v"
  return 0
}

gitleakspin_write_cache() {
  local cache="$1" attempt="$2" latest="$3" tmp
  mkdir -p "$(dirname "$cache")" 2>/dev/null || return 1
  tmp="${cache}.tmp.$$"
  printf 'attempt=%s\n' "$attempt" > "$tmp" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
  if [[ -n "$latest" ]]; then
    printf 'latest=%s\n' "$latest" >> "$tmp" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
  fi
  mv -f "$tmp" "$cache" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
  return 0
}

gitleakspin_bounded() {
  local out="$1" tmo="$2" rc=0 gpid kpid
  shift 2
  "$@" >"$out" 2>/dev/null &
  gpid=$!
  ( sleep "$tmo" && kill "$gpid" 2>/dev/null ) >/dev/null 2>&1 &
  kpid=$!
  wait "$gpid" || rc=$?
  kill "$kpid" 2>/dev/null || true
  wait "$kpid" 2>/dev/null || true
  return "$rc"
}

gitleakspin_fetch_tag() {
  local out body tag tmo
  tmo="${GITLEAKS_PIN_FETCH_TIMEOUT:-8}"
  case "$tmo" in ''|*[!0-9]*) tmo=8 ;; esac
  out="$(mktemp "${TMPDIR:-/tmp}/gitleakspin.XXXXXX")" || return 1
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    gitleakspin_bounded "$out" "$tmo" \
      gh api repos/gitleaks/gitleaks/releases/latest --jq .tag_name
  elif command -v curl >/dev/null 2>&1; then
    gitleakspin_bounded "$out" "$tmo" \
      curl -fsS --connect-timeout 3 --max-time 5 https://api.github.com/repos/gitleaks/gitleaks/releases/latest
  else
    rm -f "$out" 2>/dev/null
    return 1
  fi || { rm -f "$out" 2>/dev/null; return 1; }
  body="$(cat "$out" 2>/dev/null)"
  rm -f "$out" 2>/dev/null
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

gitleakspin_notice() {
  local cache latest
  cache="$(gitleakspin_cache_file)"
  [[ -f "$cache" ]] || return 0
  latest="$(gitleakspin_read_field latest "$cache")"
  [[ -n "$latest" ]] || return 0
  if [[ "$latest" = "v$GITLEAKS_VERSION" ]]; then
    return 0
  fi
  printf '%s\n' "gitleaks: pinned v$GITLEAKS_VERSION, latest $latest — bump bin/lib/gitleakspin.sh, then re-run bin/init-repo.sh"
  return 0
}

gitleakspin_refresh() {
  local cache lock now attempt latest prev ttl lts
  cache="$(gitleakspin_cache_file)"
  lock="${cache}.lock"
  now="$(date +%s 2>/dev/null)" || return 0
  case "$now" in ''|*[!0-9]*) return 0 ;; esac
  ttl="${GITLEAKS_PIN_TTL_SECONDS:-86400}"
  case "$ttl" in ''|*[!0-9]*) ttl=86400 ;; esac
  attempt=0
  [[ -f "$cache" ]] && attempt="$(gitleakspin_read_field attempt "$cache")"
  case "$attempt" in ''|*[!0-9]*) attempt=0 ;; esac
  if (( now - attempt < ttl )); then
    return 0
  fi
  if [[ -d "$lock" ]]; then
    lts="$(cat "$lock/ts" 2>/dev/null)"
    case "$lts" in
      ''|*[!0-9]*)
        if (( now - attempt < ttl )); then
          return 0
        fi
        ;;
      *)
        if (( now - lts < 60 )); then
          return 0
        fi
        ;;
    esac
    rm -rf "$lock" 2>/dev/null || return 0
  fi
  mkdir -p "$(dirname "$cache")" 2>/dev/null || return 0
  mkdir "$lock" 2>/dev/null || return 0
  printf '%s\n' "$now" > "$lock/ts" 2>/dev/null || true
  attempt="$(gitleakspin_read_field attempt "$cache")"
  case "$attempt" in ''|*[!0-9]*) attempt=0 ;; esac
  if (( now - attempt < ttl )); then
    rm -rf "$lock" 2>/dev/null || true
    return 0
  fi
  prev="$(gitleakspin_read_field latest "$cache")"
  gitleakspin_write_cache "$cache" "$now" "$prev" \
    || { rm -rf "$lock" 2>/dev/null; return 0; }
  latest="$(gitleakspin_fetch_tag)" \
    || { rm -rf "$lock" 2>/dev/null; return 0; }
  gitleakspin_write_cache "$cache" "$now" "$latest" || true
  rm -rf "$lock" 2>/dev/null || true
  return 0
}

gitleakspin_report_sync() {
  gitleakspin_refresh || return 0
  gitleakspin_notice || return 0
  return 0
}
