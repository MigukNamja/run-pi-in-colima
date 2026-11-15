afkdoctor_launchd_loaded() {
  command -v launchctl >/dev/null 2>&1 || return 1
  launchctl list 2>/dev/null | awk -v lbl="$1" '$3 == lbl { found = 1 } END { exit found ? 0 : 1 }'
}

afkdoctor_plist_dirs() {
  printf '%s\n' "$HOME/Library/LaunchAgents" "/Library/LaunchAgents" "/Library/LaunchDaemons"
}

afkdoctor_plist_label() {
  local b="${1##*/}"
  printf '%s\n' "${b%.plist}"
}

afkdoctor_repo_plist_files() {
  local dir f
  while IFS= read -r dir; do
    [[ -d "$dir" ]] || continue
    for f in "$dir"/*.plist; do
      [[ -f "$f" ]] || continue
      if grep -qF "$REPO_ROOT/bin/afk.sh" "$f" 2>/dev/null; then
        printf '%s\n' "$f"
      fi
    done
  done < <(afkdoctor_plist_dirs)
}

afkdoctor_launchd_repo_plists() {
  local f
  while IFS= read -r f; do
    afkdoctor_plist_label "$f"
  done < <(afkdoctor_repo_plist_files)
}

afkdoctor_launchd_loaded_candidates() {
  local out="" lbl
  while IFS= read -r lbl; do
    [[ -n "$lbl" ]] || continue
    if afkdoctor_launchd_loaded "$lbl"; then
      if [[ -z "$out" ]]; then out="$lbl"; else out="$out
$lbl"; fi
    fi
  done < <(afkdoctor_launchd_repo_plists)
  printf '%s\n' "$out"
  return 0
}

afkdoctor_launchd_plist_for() {
  local lbl="$1" f
  while IFS= read -r f; do
    if [[ "$(afkdoctor_plist_label "$f")" == "$lbl" ]]; then
      printf '%s\n' "$f"
      return 0
    fi
  done < <(afkdoctor_repo_plist_files)
  return 0
}
