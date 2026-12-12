#!/usr/bin/env bash
set -u

. "$(dirname "${BASH_SOURCE[0]}")/tools.sh"

MANIFEST=vito/cezar/lib/tools.list
REPAIR="vito/cezar-image/build.sh"

tooldrift_reported() {
  local line="$1" tok
  line="${line%%$'\n'*}"
  for tok in $line; do
    case "$tok" in [0-9]*) printf '%s' "$tok"; return 0 ;; esac
  done
  printf 'no version'
}

tooldrift_judge() {
  local name="$1" pin="$2" check="$3" path have
  [ "$check" = "-" ] && check=""
  path="$(command -v "$name" 2>/dev/null)" || {
    printf 'tooldrift: %s is missing from this container, %s pins %s\n' "$name" "$MANIFEST" "$pin"
    return 1
  }
  have="$("$path" "${check:---version}" 2>&1)"
  version_reports "$pin" "$have" && return 0
  printf 'tooldrift: %s is %s, %s pins %s\n' "$path" "$(tooldrift_reported "$have")" "$MANIFEST" "$pin"
  return 1
}

tooldrift_check() {
  local name kind version tag repo asset binpath sx sa check pin judged=0 stale=0
  [ -r "$TOOLS_LIST" ] || { printf 'tooldrift: %s is unreadable, refusing to judge this container\n' "$MANIFEST"; return 1; }
  while IFS='|' read -r name kind version tag repo asset binpath sx sa check; do
    pin="$(tool_row_version "$kind" "$version")"
    [ -n "$pin" ] || continue
    judged=$((judged + 1))
    tooldrift_judge "$name" "$pin" "$check" || stale=1
  done < <(tools_rows)
  [ "$judged" -gt 0 ] || { printf 'tooldrift: no row of %s names a version to judge\n' "$MANIFEST"; return 1; }
  if [ "$stale" -ne 0 ]; then
    printf 'tooldrift: the container is older than the manifest, rebuild the image with %s before dispatching further runs\n' "$REPAIR"
    return 1
  fi
  printf 'tooldrift: %s pinned row(s) judged, all match\n' "$judged"
}

tooldrift_check