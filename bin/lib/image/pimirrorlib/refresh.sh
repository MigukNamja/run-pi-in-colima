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
