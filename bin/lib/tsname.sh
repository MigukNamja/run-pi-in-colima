tsname_sanitize() {
  local tsname_out
  tsname_out="$(printf '%s' "$1" \
    | LC_ALL=C tr '[:upper:]' '[:lower:]' \
    | LC_ALL=C sed -e 's/[^a-z0-9]\{1,\}/-/g' -e 's/^-*//' -e 's/-*$//' \
    | LC_ALL=C cut -c1-4 \
    | LC_ALL=C sed -e 's/-$//')" || return 1
  printf '%s\n' "$tsname_out"
  [[ -n "$tsname_out" ]]
}
