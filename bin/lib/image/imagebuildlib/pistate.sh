pi_state_packages() {
  [[ -f "$1" ]] || { printf 'ERROR: pi_state_packages needs the rendered Dockerfile: %s\n' "$1" >&2; return 1; }
  sed -nE 's/^RUN cd \/home\/agent && for p in (.*) ; do pi install "npm:\$p".*/\1/p' "$1" \
    | tr -d '"' | tr ' ' '\n' | sed '/^$/d'
}

pi_state_manifest() {
  local df="$1" p name pkgjson vline ver
  local pi_ver="absent"
  pi_ver="$(pi --version 2>/dev/null)" || pi_ver="absent"
  printf 'pi-core %s\n' "$pi_ver"
  while IFS= read -r p; do
    [[ -n "$p" ]] || continue
    name="$(pimirror_strip_version "$p")"
    ver="absent"
    pkgjson="$HOME/.pi/agent/npm/node_modules/$name/package.json"
    if [[ -f "$pkgjson" ]]; then
      vline="$(grep -m1 -E '"version"[[:space:]]*:' "$pkgjson" 2>/dev/null)" || vline=""
      if [[ -n "$vline" ]]; then
        ver="$(printf '%s\n' "$vline" | sed -E 's/^.*"version"[[:space:]]*:[[:space:]]*"?([^",]*)"?.*/\1/')"
        [[ -n "$ver" ]] || ver="absent"
      fi
    fi
    printf 'pkg %s %s\n' "$name" "$ver"
  done < <(pi_state_packages "$df")
}

# pi_state_fresh STATEFILE MANIFEST — pi-state freshness predicate: exits 0
#   iff the state file exists AND still holds MANIFEST (the last build saw
#   exactly this host state). A missing state file is NEVER fresh: unknown
#   baked state → forced rebuild (this is how pre-#153 images, the frozen
#   ones the issue is about, get refreshed on first launch). Condition
#   context only — same contract as image_up_to_date.
pi_state_fresh() {
  [[ -f "$1" ]] && [[ "$(<"$1")" == "$2" ]]
}

# pi_state_write STATEFILE MANIFEST — commits the manifest; the caller's
pi_state_write() {
  printf '%s\n' "$2" > "$1"
}

pi_state_diff() {
  if [[ -f "$1" ]]; then
    diff "$1" <(printf '%s\n' "$2") 2>/dev/null | sed 's/^/  /' || true
  else
    printf '%s\n' "$2" | sed 's/^/  /'
  fi
}
