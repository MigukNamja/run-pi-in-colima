

dockerignore_entries() {
  case "$1" in
    root) dockerignore_entries_root ;;
    interactive) dockerignore_entries_interactive ;;
    *)
      echo "dockerignore_entries: unknown variant '$1' (root|interactive)" >&2
      return 1
      ;;
  esac
}

dockerignore_entries_root() {
  printf '%s\n' \
    'node_modules' \
    '.git' \
    '.sandcastle/pi-sessions/' \
    '.sandcastle/logs/' \
    '.sandcastle/worktrees/' \
    '.sandcastle/.image-build-hash' \
    '.sandcastle/.image-build-hash-afk' \
    '.sandcastle/.pi-state' \
    '.sandcastle/.pi-state-afk' \
    '.sandcastle/ssh/' \
    '.sandcastle/esbuild-cache/'
}

dockerignore_entries_interactive() {
  printf '%s\n' \
    'pi-sessions/' \
    'logs/' \
    'worktrees/' \
    '.image-build-hash' \
    '.image-build-hash-afk' \
    '.pi-state' \
    '.pi-state-afk' \
    'ssh/' \
    'esbuild-cache/'
}

ensure_dockerignore() {
  local f="$1"; shift
  local e
  [[ -d "$(dirname "$f")" ]] || mkdir -p "$(dirname "$f")"
  if [[ -f "$f" ]]; then
    if [[ -s "$f" ]] && [[ "$(tail -c 1 "$f")" != "" ]]; then
      printf '\n' >> "$f"
    fi
  else
    : > "$f"
  fi
  for e in "$@"; do
    grep -qxF "$e" "$f" || printf '%s\n' "$e" >> "$f"
  done
}
