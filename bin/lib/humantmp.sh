
HUMANTMP_MARKER="# --- added by bin/init-repo.sh: ephemeral shared human location (GLOSSARY) ---"

ensure_human_tmp() {
  if ! mkdir -p tmp; then
    printf 'ensure_human_tmp: cannot create tmp/ — does a non-directory named tmp block the path?\n' >&2
    return 1
  fi
  if [[ -f .gitignore ]]; then
    if grep -Eq '^(tmp/|tmp|/tmp/|/tmp)[[:space:]]*$' .gitignore; then
      return 0
    fi
    if [[ -s .gitignore ]] && [[ "$(tail -c 1 .gitignore)" != "" ]]; then
      printf '\n' >> .gitignore || return 1
    fi
    { printf '%s\n' "$HUMANTMP_MARKER"; printf '%s\n' 'tmp/'; } >> .gitignore || return 1
    printf 'appended\n'
  else
    { printf '%s\n' "$HUMANTMP_MARKER"; printf '%s\n' 'tmp/'; } > .gitignore || return 1
    printf 'created\n'
  fi
}
