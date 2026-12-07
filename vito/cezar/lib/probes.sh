need_cmd() {
  if command -v "$1" >/dev/null 2>&1; then
    return 0
  fi
  rep missing "$1" "not on PATH${2:+ ($2)}"
  return 1
}

check_pinned() {
  local name="$1" pin="$2" out first field matched=
  need_cmd "$name" "pin $pin" || return 0
  out="$("$name" "${3:---version}" 2>&1)"
  first="${out%%$'\n'*}"
  read -ra field <<<"${out//[[:space:]]/ }"
  for field in "${field[@]}"; do
    if [ "$field" = "$pin" ]; then matched=yes; break; fi
  done
  if [ -n "$matched" ]; then
    rep ok "$name" "$first (pin $pin)"
  else
    rep missing "$name" "got '$first', pin $pin"
  fi
}

check_plain() {
  need_cmd "$1" || return 0
  rep ok "$1" "$("$1" --version 2>&1 | head -n 1)"
}

check_git() {
  local min got
  min="$(pin_const RECONCILE_MIN_GIT)"
  need_cmd git ">= $min" || return 0
  got="$(git --version | first_version)"
  if ver_ge "${got:-0.0}" "$min"; then
    rep ok git "$got (>= $min)"
  else
    rep missing git "$got, need >= $min"
  fi
}

check_node() {
  local pin got
  pin="$(node_pin)"
  need_cmd node "major $pin" || return 0
  got="$(node -p process.versions.node 2>/dev/null)"
  if [ "${got%%.*}" = "$pin" ]; then
    rep ok node "$got (major pin $pin)"
  else
    rep missing node "$got, major pin $pin"
  fi
}

check_bash() {
  local min have
  min="$(pin_const SUITE_MIN_BASH)"
  have="${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"
  if ver_ge "$have" "$min"; then
    rep ok bash "$have (>= $min)"
  else
    rep missing bash "$have, need >= $min"
  fi
}

check_esbuild() {
  local bin="$TARGET/node_modules/.bin/esbuild" got
  [ -x "$bin" ] || { rep missing esbuild "$bin not executable (install the libraries in the sandbox)"; return 0; }
  if got="$("$bin" --version 2>&1)"; then
    rep ok esbuild "$got"
  else
    rep missing esbuild "does not run here (host binary?): $got"
  fi
}

check_memory() {
  local kb
  kb="$(sed -n 's/^MemAvailable:[[:space:]]*\([0-9]*\) kB.*/\1/p' "${CEZAR_MEMINFO:-/proc/meminfo}" 2>/dev/null | head -n 1)"
  if [ -z "$kb" ]; then
    rep warn memory "available memory unreadable; v8tolcov needs about 8 GB"
  elif [ "$kb" -ge 8000000 ]; then
    rep ok memory "$((kb / 1024)) MB available"
  else
    rep missing memory "$((kb / 1024)) MB available, v8tolcov needs about 8 GB"
  fi
}

check_proxy_warning() {
  local err
  command -v node >/dev/null 2>&1 || return 0
  err="$(node -e 0 2>&1 >/dev/null || true)"
  case "$err" in
    *UNDICI-EHPA*) rep missing node-proxy "UNDICI-EHPA warning on stderr breaks stderr-exact tests" ;;
    *) rep ok node-proxy "no proxy warning on stderr" ;;
  esac
}

dep_cruiser_pin() {
  awk -F'"' '/"node_modules\/dependency-cruiser": \{/{hit=1; next} hit && /"version":/ {print $4; exit}' "$TARGET/package-lock.json"
}

check_libs() {
  local bin="$TARGET/node_modules/.bin/depcruise" want got
  want="$(dep_cruiser_pin)"
  if [ ! -x "$bin" ]; then
    rep missing libs "no node_modules/.bin/depcruise (library install incomplete; fix: bash bin/lib/safeinstall.sh host ci)"
    return 0
  fi
  if [ -z "$want" ]; then
    rep missing libs "package-lock.json names no dependency-cruiser version"
    return 0
  fi
  got="$("$bin" --version 2>&1 | head -n 1)"
  if [ "$got" = "$want" ]; then
    rep ok libs "dependency-cruiser $got, the version package-lock.json pins"
  else
    rep missing libs "dependency-cruiser is '$got', package-lock.json pins $want"
  fi
}
