pimirror_host_pkgs() {
  local f="${PIMIRROR_HOST_SETTINGS:-${HOME%/}/.pi/agent/settings.json}"
  [[ -f "$f" ]] || return 1
  if ! grep -qE '"packages"[[:space:]]*:' "$f"; then
    printf 'pimirror: no packages key in %s — drift check skipped\n' "$f" >&2
    return 1
  fi
  local block e
  block="$(awk '
    !pk && index($0, "\"packages\"") { pk = 1; line = $0 }
    pk {
      if (line == "") line = $0
      j = index(line, "[")
      if (j) line = substr(line, j + 1)
      i = index(line, "]")
      if (i) { line = substr(line, 1, i - 1); pk = 2 }
      print line
      if (pk == 2) exit
      line = ""
      next
    }
  ' "$f")" || return 1
  [[ -n "$block" ]] || return 0
  while IFS= read -r e; do
    [[ "$e" == "packages" ]] && continue
    e="${e#npm:}"
    e="$(pimirror_strip_version "$e")"
    if [[ -n "$e" ]]; then printf '%s\n' "$e"; fi
  done < <(printf '%s\n' "$block" | grep -oE '"[^"]+"' | tr -d '"')
  return 0
}

pimirror_rendered_names() {
  local file="$1" line list w bare
  line="$(grep -m1 '^RUN cd /home/agent && for p in ' "$file")" || {
    printf 'pimirror: %s: extension install line not found (unexpected Dockerfile shape) — run bin/init-repo.sh to re-render.\n' "$file" >&2
    return 1
  }
  list="${line#RUN cd /home/agent && for p in }"
  list="${list%% ; do pi install*}"
  for w in $list; do
    bare="${w%\"}"
    bare="${bare#\"}"
    [[ -z "$bare" ]] && continue
    pimirror_strip_version "$bare"
  done
  return 0
}

pimirror_drift_sets() {
  local rendered="$1" host="$2" added="" removed=""
  if [[ -n "$rendered" && -n "$host" ]]; then
    added="$(printf '%s\n' "$rendered" | LC_ALL=C sort | comm -13 - <(printf '%s\n' "$host" | LC_ALL=C sort))"
    removed="$(printf '%s\n' "$rendered" | LC_ALL=C sort | comm -23 - <(printf '%s\n' "$host" | LC_ALL=C sort))"
  elif [[ -z "$rendered" && -n "$host" ]]; then
    added="$host"
  elif [[ -n "$rendered" && -z "$host" ]]; then
    removed="$rendered"
  fi
  PM_DRIFT_ADDED="$added"
  PM_DRIFT_REMOVED="$removed"
}

pimirror_drift_report() {
  local file="$1"
  printf 'pimirror: package-list drift between your host and %s:\n' "$file" >&2
  if [[ -n "$PM_DRIFT_ADDED" ]]; then
    printf 'pimirror:   installed on your host, missing from the image: %s\n' "$(printf '%s\n' "$PM_DRIFT_ADDED" | tr '\n' ' ' | sed 's/ $//')" >&2
  fi
  if [[ -n "$PM_DRIFT_REMOVED" ]]; then
    printf 'pimirror:   baked in the image, no longer on your host: %s\n' "$(printf '%s\n' "$PM_DRIFT_REMOVED" | tr '\n' ' ' | sed 's/ $//')" >&2
  fi
  printf 'pimirror:   the image package LIST is repo-owned — NPM_EXTENSIONS in bin/init-repo.sh (only\npimirror:   the versions mirror your host, ADR-0010). To sync the image: edit that array, then\npimirror:   re-run bin/init-repo.sh (re-render + rebuild).\n' >&2
}

pimirror_drift() {
  local file="$1" rendered host host_ok=0
  rendered="$(pimirror_rendered_names "$file")" || return 1
  if host="$(pimirror_host_pkgs)"; then host_ok=1; fi
  if [[ "$host_ok" -ne 1 ]]; then
    printf 'same\n'
    return 0
  fi
  pimirror_drift_sets "$rendered" "$host"
  if [[ -z "$PM_DRIFT_ADDED" && -z "$PM_DRIFT_REMOVED" ]]; then
    printf 'same\n'
    return 0
  fi
  printf 'drift\n'
  pimirror_drift_report "$file"
  return 0
}
