launcher_notices() {
  case "$1" in
    colored)
      info() { printf '\033[32m==>\033[0m %s\n' "$*"; }
      warn() { printf '\033[33mWARNING:\033[0m %s\n' "$*" >&2; }
      launcher_prelude_refuse() { printf '\033[31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }
      ;;
    plain)
      info() { printf '==> %s\n' "$*"; }
      warn() { printf 'WARNING: %s\n' "$*" >&2; }
      launcher_prelude_refuse() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
      ;;
    *)
      return 1
      ;;
  esac

  source bin/lib/advisorstage.sh 2>/dev/null \
    || launcher_prelude_refuse "bin/lib/advisorstage.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
  advisorstage_promote || warn "advisor config promotion failed — the launch continues with the config already staged."

  source bin/lib/gitleakspin.sh 2>/dev/null \
    || warn "bin/lib/gitleakspin.sh could not be sourced — this launch runs without the gitleaks notice."
  if command -v gitleakspin_notice >/dev/null 2>&1; then
    gitleakspin_notice
    ( gitleakspin_refresh ) </dev/null >/dev/null 2>&1 &
  fi

  source bin/lib/zanitynotice.sh 2>/dev/null \
    || warn "bin/lib/zanitynotice.sh could not be sourced — this launch runs without the zanity notice."
  if command -v zanitynotice >/dev/null 2>&1; then
    zanitynotice
    ( ZANITY_PIN_ALLOW_FETCH=1 zanitynotice_refresh ) </dev/null >/dev/null 2>&1 &
  fi
  return 0
}
