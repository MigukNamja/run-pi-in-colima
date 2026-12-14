afkdoctor_crontab_lines() {
  command -v crontab >/dev/null 2>&1 || return 0
  local rc=0
  crontab -l 2>/dev/null || rc=$?
  [[ $rc -eq 0 || $rc -eq 1 ]] || return "$rc"
  return 0
}

afkdoctor_cron_repo_lines() {
  local line
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    case "$line" in \#*) continue ;; esac
    case "$line" in *"$REPO_ROOT/bin/afk.sh"*) printf '%s\n' "$line" ;; esac
  done < <(afkdoctor_crontab_lines)
  return 0
}

afkdoctor_cron_repo_commented_lines() {
  local line
  while IFS= read -r line; do
    case "$line" in \#*) case "$line" in *"$REPO_ROOT/bin/afk.sh"*) printf '%s\n' "$line" ;; esac ;; esac
  done < <(afkdoctor_crontab_lines)
  return 0
}

afkdoctor_cron_repo_all_lines() {
  local line
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    case "$line" in *"$REPO_ROOT/bin/afk.sh"*) printf '%s\n' "$line" ;; esac
  done < <(afkdoctor_crontab_lines)
  return 0
}

afkdoctor_cron_exact() {
  local want="$1" line
  while IFS= read -r line; do
    if [[ "$line" == "$want" ]]; then
      printf '%s\n' "$line"
      return 0
    fi
  done < <(afkdoctor_crontab_lines)
  return 1
}
