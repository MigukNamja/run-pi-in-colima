ZANITY_REPO=benomahony/zanity

zanitynotice_manifest() {
  if [ -n "${ZANITY_MANIFEST:-}" ]; then
    printf '%s' "$ZANITY_MANIFEST"
    return 0
  fi
  local root
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd -P)" || return 1
  printf '%s' "$root/vito/cezar/lib/tools.list"
}

zanitynotice_pinned() {
  local manifest
  manifest="$(zanitynotice_manifest)" || return 1
  [ -f "$manifest" ] || return 1
  sed -n 's/^zanity|binary|\([0-9][0-9.]*\)|.*/\1/p' "$manifest" 2>/dev/null | head -n 1
  return 0
}

zanitynotice_newer() {
  local l="${1#v}" p="${2#v}" i lv pv n
  case "$l" in ''|*[!0-9.]*|*.|*..*) return 1 ;; esac
  case "$p" in ''|*[!0-9.]*|*.|*..*) return 1 ;; esac
  [ "$l" != "$p" ] || return 1
  local IFS=.
  local -a L=($l) P=($p)
  n="${#L[@]}"
  [ "${#P[@]}" -gt "$n" ] && n="${#P[@]}"
  for ((i = 0; i < n; i++)); do
    lv="$((10#${L[i]:-0}))"
    pv="$((10#${P[i]:-0}))"
    if [ "$lv" -gt "$pv" ]; then return 0; fi
    if [ "$lv" -lt "$pv" ]; then return 1; fi
  done
  return 1
}

zanitynotice_cache_file() {
  printf '%s' "${ZANITY_PIN_CACHE:-.sandcastle/.zanity-release-check}"
}

zanitynotice_read_field() {
  local v
  v="$(sed -n "s/^$1=//p" "$2" 2>/dev/null | tail -n 1)" || true
  printf '%s' "$v"
  return 0
}

zanitynotice_bounded() {
  local out="$1" tmo="$2" rc=0 gpid kpid
  shift 2
  "$@" >"$out" 2>/dev/null &
  gpid=$!
  ( sleep "$tmo" & nap=$!; trap 'kill "$nap" 2>/dev/null; exit 0' TERM; wait "$nap" && kill "$gpid" 2>/dev/null ) >/dev/null 2>&1 &
  kpid=$!
  wait "$gpid" || rc=$?
  kill "$kpid" 2>/dev/null || true
  wait "$kpid" 2>/dev/null || true
  return "$rc"
}

zanitynotice_fetch_timeout() {
  local tmo="${ZANITY_PIN_FETCH_TIMEOUT:-8}"
  case "$tmo" in ''|*[!0-9]*) tmo=8 ;; esac
  printf '%s' "$tmo"
}

zanitynotice_fetch_body() {
  local out="$1" tmo
  tmo="$(zanitynotice_fetch_timeout)"
  if command -v gh >/dev/null 2>&1 && zanitynotice_bounded "$out" "$tmo" gh auth status; then
    zanitynotice_bounded "$out" "$tmo" gh api "repos/$ZANITY_REPO/releases/latest" --jq .tag_name && return 0
  elif command -v curl >/dev/null 2>&1; then
    zanitynotice_bounded "$out" "$tmo" \
      curl -fsS --connect-timeout 3 --max-time 5 "https://api.github.com/repos/$ZANITY_REPO/releases/latest" && return 0
  fi
  return 1
}

zanitynotice_tag_of() {
  local body="$1" tag
  case "$body" in
    *tag_name*) tag="$(printf '%s\n' "$body" | sed -n 's/.*"tag_name"[^"]*"\([^"]*\)".*/\1/p' | tail -n 1)" ;;
    v[0-9]*) tag="$(printf '%s\n' "$body" | head -n 1)" ;;
    *) return 1 ;;
  esac
  [ -n "$tag" ] || return 1
  printf '%s' "$tag"
  return 0
}

zanitynotice_fetch_tag() {
  local out tag
  out="$(mktemp "${TMPDIR:-/tmp}/zanitynotice.XXXXXX")" || return 1
  if ! zanitynotice_fetch_body "$out"; then
    rm -f "$out" 2>/dev/null
    return 1
  fi
  tag="$(zanitynotice_tag_of "$(cat "$out" 2>/dev/null)")" || { rm -f "$out" 2>/dev/null; return 1; }
  rm -f "$out" 2>/dev/null
  printf '%s' "$tag"
  return 0
}

zanitynotice_int_or() {
  case "$1" in
    ''|*[!0-9]*) printf '%s' "$2" ;;
    *) printf '%s' "$1" ;;
  esac
}

zanitynotice_due() {
  local now attempt ttl
  now="$(zanitynotice_int_or "$(date +%s 2>/dev/null)" 0)"
  [ "$now" -gt 0 ] || return 1
  ttl="$(zanitynotice_int_or "${ZANITY_PIN_TTL_SECONDS:-86400}" 86400)"
  attempt="$(zanitynotice_int_or "$(zanitynotice_read_field attempt "$1")" 0)"
  [ $((now - attempt)) -ge "$ttl" ]
}

zanitynotice_write_cache() {
  local cache="$1" attempt="$2" latest="$3" tmp
  mkdir -p "$(dirname "$cache")" 2>/dev/null || return 1
  tmp="${cache}.tmp.$$"
  printf 'attempt=%s\n' "$attempt" >"$tmp" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
  if [ -n "$latest" ]; then
    printf 'latest=%s\n' "$latest" >>"$tmp" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
  fi
  mv -f "$tmp" "$cache" 2>/dev/null || { rm -f "$tmp" 2>/dev/null; return 1; }
  return 0
}

zanitynotice_refresh() {
  local cache now latest prev
  [ "${ZANITY_PIN_ALLOW_FETCH:-}" = 1 ] || return 0
  cache="$(zanitynotice_cache_file)"
  if [ -f "$cache" ] && ! zanitynotice_due "$cache"; then return 0; fi
  now="$(zanitynotice_int_or "$(date +%s 2>/dev/null)" 0)"
  [ "$now" -gt 0 ] || return 0
  prev="$(zanitynotice_read_field latest "$cache")"
  zanitynotice_write_cache "$cache" "$now" "$prev" || return 0
  latest="$(zanitynotice_fetch_tag)" || return 0
  zanitynotice_write_cache "$cache" "$now" "$latest" || true
  return 0
}

zanitynotice() {
  local cache latest pinned
  cache="$(zanitynotice_cache_file)"
  [ -f "$cache" ] || return 0
  latest="$(zanitynotice_read_field latest "$cache")"
  [ -n "$latest" ] || return 0
  pinned="$(zanitynotice_pinned)" || pinned=""
  [ -n "$pinned" ] || return 0
  zanitynotice_newer "$latest" "$pinned" || return 0
  printf '%s\n' "zanity update available: ${pinned} -> ${latest#v} (pinned in tools.list)"
  return 0
}

zanitynotice_report() {
  ZANITY_PIN_ALLOW_FETCH=1 zanitynotice_refresh || true
  zanitynotice || true
  return 0
}