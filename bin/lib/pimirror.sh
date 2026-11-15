
PIMIRROR_DOCKERFILE_PAYLOAD="tui-run/src/pipatch-cli.mjs"
PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS="bin/lib/tpl/ghfetch.sh.tpl"
PIMIRROR_TPL_SHA_DOCKERFILE="720cef677a9db5fb4f8a2189df4fb02f73a74b23c5a9af8964ffdd23dc915e99"
PIMIRROR_TPL_SHA_DOCKERFILE_AFK="834be6f1368875da5f772a0748dc8df664565026f546e8d6be013c3caeb0d79e"

pimirror_stamp_line() {
  printf '# ADR-0010 render stamp: tpl %s sha256:%s — template changed? run bin/init-repo.sh\n' "$1" "$2"
}

pimirror_stamp_append() {
  local file="$1" tmp line
  if [[ -f "$file" ]] && grep -q '^# ADR-0010 render stamp: ' "$file"; then
    tmp="$(mktemp "${file%/*}/.pimirror.XXXXXX")" || { printf 'pimirror: mktemp failed next to %s\n' "$file" >&2; return 1; }
    grep -v '^# ADR-0010 render stamp: ' "$file" > "$tmp" || true
    mv -f "$tmp" "$file"
  fi
  pimirror_stamp_line "$2" "$3" >> "$file"
}

pimirror_stamp_ok() {
  local file="$1" want="$2" got=""
  if [[ -f "$file" ]]; then
    got="$(sed -nE 's/^# ADR-0010 render stamp: tpl [^ ]+ sha256:([0-9a-f]{64}).*/\1/p' "$file" | head -n 1)"
  fi
  if [[ "$got" != "$want" ]]; then
    printf 'pimirror: %s rendered from an older template (stamp: %s, expected: %s) — run bin/init-repo.sh to re-render.\n' "$file" "${got:-none}" "$want" >&2
    return 1
  fi
}

pimirror_semver_ok() {
  [[ "$1" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$ ]] || return 1
  [[ "$1" != 0.0.0-* ]]
}

pimirror_pkg_version() {
  local pkg="$1"
  local mf="${HOME%/}/.pi/agent/npm/node_modules/$pkg/package.json"
  [[ -f "$mf" ]] || return 0
  sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$mf" | head -n 1
  return 0
}

pimirror_cli_version() {
  local raw v=""
  raw="$(pi --version 2>/dev/null | head -n 1 || true)"
  if [[ -n "$raw" ]]; then
    v="$(printf '%s\n' "$raw" | sed -nE 's/^v?([0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?).*/\1/p' | head -n 1)"
  fi
  if [[ -n "$v" ]] && pimirror_semver_ok "$v"; then
    printf '%s\n' "$v"
  fi
  return 0
}

pimirror_cli_pkg() {
  local v
  v="$(pimirror_cli_version)"
  if [[ -n "$v" ]]; then
    printf '@earendil-works/pi-coding-agent@%s\n' "$v"
  else
    printf 'pimirror: pi CLI version not detectable on this host — rendering bare (image floats to latest)\n' >&2
    printf '@earendil-works/pi-coding-agent\n'
  fi
}

pimirror_strip_version() {
  printf '%s\n' "$1" | sed -E 's/@[0-9][0-9A-Za-z.+-]*$//'
}

pimirror_decorate_list() {
  local list="$1" out="" w bare name v
  for w in $list; do
    if [[ "$w" != '"'* ]]; then
      printf 'pimirror: unexpected package token in install line (not quoted): %s\n' "$w" >&2
      return 1
    fi
    bare="${w%\"}"
    bare="${bare#\"}"
    if [[ -z "$bare" ]]; then
      out="$out\"\" "
      continue
    fi
    if [[ ! "$bare" =~ ^[@A-Za-z0-9/._-]+$ ]]; then
      printf 'pimirror: unexpected package token in install line: %s\n' "$w" >&2
      return 1
    fi
    name="$(pimirror_strip_version "$bare")"
    v="$(pimirror_pkg_version "$name")"
    if [[ -n "$v" ]] && pimirror_semver_ok "$v"; then
      out="$out\"${name}@${v}\" "
    else
      out="$out\"${name}\" "
      printf 'pimirror: %s not pinned (host install missing or non-semver version%s) — floating\n' "$name" "${v:+" (host: $v)"}" >&2
    fi
  done
  printf '%s\n' "$out"
}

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

PM_REFRESH_CONTENT="" PM_REFRESH_TAIL_NL=""
PM_REFRESH_NEW="" PM_REFRESH_SEEN_CLI=0 PM_REFRESH_SEEN_LIST=0

pimirror_refresh_read() {
  local out
  out="$(cat "$1" && printf x)" || { printf 'pimirror: cannot read %s\n' "$1" >&2; return 1; }
  out="${out%x}"
  if [[ "$out" == *$'\n' ]]; then
    PM_REFRESH_TAIL_NL=$'\n'
    out="${out%$'\n'}"
  else
    PM_REFRESH_TAIL_NL=""
  fi
  PM_REFRESH_CONTENT="$out"
}

pimirror_refresh_line() {
  local line="$1" mode="$2" cli_line="$3" new_list
  if [[ "$line" == "RUN npm install -g @earendil-works/pi-coding-agent" \
     || "$line" == "RUN npm install -g @earendil-works/pi-coding-agent@"* ]]; then
    PM_REFRESH_SEEN_CLI=1
    PM_REFRESH_NEW="$cli_line"
  elif [[ "$mode" == full && "$line" == "RUN cd /home/agent && for p in "*'pi install "npm:$p"'* ]]; then
    PM_REFRESH_SEEN_LIST=1
    new_list="${line#RUN cd /home/agent && for p in }"
    new_list="${new_list%% ; do pi install*}"
    new_list="$(pimirror_decorate_list "$new_list")" || return 1
    PM_REFRESH_NEW="RUN cd /home/agent && for p in ${new_list} ; do pi install \"npm:\$p\" --no-approve || exit 1; done"
  else
    PM_REFRESH_NEW="$line"
  fi
  return 0
}

pimirror_refresh_write() {
  local file="$1" out="$2" tmp
  tmp="$(mktemp "${file%/*}/.pimirror.XXXXXX")" || { printf 'pimirror: mktemp failed next to %s\n' "$file" >&2; return 1; }
  if ! printf '%s' "$out" > "$tmp"; then
    rm -f "$tmp"
    printf 'pimirror: write failed: %s\n' "$file" >&2
    return 1
  fi
  if ! mv -f "$tmp" "$file"; then
    rm -f "$tmp"
    printf 'pimirror: mv failed: %s\n' "$file" >&2
    return 1
  fi
}

pimirror_refresh_check() {
  local file="$1" mode="$2"
  if [[ "$mode" != full && "$mode" != cli ]]; then
    printf 'pimirror: refresh mode must be full|cli, got: %s\n' "$mode" >&2
    return 1
  fi
  if [[ ! -f "$file" ]]; then
    printf 'pimirror: %s missing — run bin/init-repo.sh to provision.\n' "$file" >&2
    return 1
  fi
  return 0
}

pimirror_refresh_rewrite() {
  local out="$1" mode="$2" new_cli_line="$3"
  local acc="" line new
  while IFS= read -r line || [[ -n "$line" ]]; do
    pimirror_refresh_line "$line" "$mode" "$new_cli_line" || return 1
    new="$PM_REFRESH_NEW"
    if [[ "$new" != "$line" ]]; then PM_REFRESH_CHANGED=1; fi
    acc="$acc$new"$'\n'
  done < <(printf '%s' "$out")
  acc="${acc%$'\n'}"
  PM_REFRESH_REWRITE="$acc$PM_REFRESH_TAIL_NL"
}

pimirror_refresh_seen() {
  local file="$1" mode="$2"
  if [[ "${PM_REFRESH_SEEN_CLI}" -ne 1 ]]; then
    printf 'pimirror: %s: pi CLI install line not found (unexpected Dockerfile shape) — run bin/init-repo.sh to re-render.\n' "$file" >&2
    return 1
  fi
  if [[ "$mode" == full && "${PM_REFRESH_SEEN_LIST}" -ne 1 ]]; then
    printf 'pimirror: %s: extension install line not found (unexpected Dockerfile shape) — run bin/init-repo.sh to re-render.\n' "$file" >&2
    return 1
  fi
  return 0
}

pimirror_refresh() {
  local file="$1" mode="${2:-full}"
  pimirror_refresh_check "$file" "$mode" || return 1
  local out changed=0
  pimirror_refresh_read "$file" || return 1
  out="$PM_REFRESH_CONTENT"
  local cli_pkg new_cli_line
  cli_pkg="$(pimirror_cli_pkg)"
  new_cli_line="RUN npm install -g $cli_pkg"
  PM_REFRESH_SEEN_CLI=0; PM_REFRESH_SEEN_LIST=0; PM_REFRESH_CHANGED=0
  pimirror_refresh_rewrite "$out" "$mode" "$new_cli_line" || return 1
  pimirror_refresh_seen "$file" "$mode" || return 1
  out="$PM_REFRESH_REWRITE"
  changed="$PM_REFRESH_CHANGED"
  if [[ "$changed" -eq 1 ]]; then
    pimirror_refresh_write "$file" "$out" || return 1
    printf 'changed\n'
  else
    printf 'unchanged\n'
  fi
}
