
HUMANTMP_MARKER="# --- added by bin/init-repo.sh: ephemeral shared human location (GLOSSARY) ---"

humantmp_gitignore_covers_tmp() {
  [[ -f .gitignore ]] && grep -Eq '^(tmp/|tmp|/tmp/|/tmp)[[:space:]]*$' .gitignore
}

humantmp_ensure_trailing_newline() {
  [[ -s .gitignore ]] && [[ "$(tail -c 1 .gitignore)" != "" ]] || return 0
  printf '\n' >> .gitignore || return 1
}

humantmp_write_block() {
  local mode="$1"
  { printf '%s\n' "$HUMANTMP_MARKER"; printf '%s\n' 'tmp'; } >> .gitignore || return 1
  if [[ "$mode" == "create" ]]; then
    printf 'created\n'
  else
    printf 'appended\n'
  fi
}

ensure_human_tmp() {
  if ! mkdir -p tmp; then
    printf 'ensure_human_tmp: cannot create tmp/ — does a non-directory named tmp block the path?\n' >&2
    return 1
  fi
  if [[ -f .gitignore ]]; then
    humantmp_gitignore_covers_tmp && return 0
    humantmp_ensure_trailing_newline || return 1
    humantmp_write_block append || return 1
  else
    humantmp_write_block create || return 1
  fi
}
