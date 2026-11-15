report_find_repowise() {
  if [ -n "${REPORT_REPOWISE:-}" ]; then
    [ -x "$REPORT_REPOWISE" ] && printf '%s\n' "$REPORT_REPOWISE"
    return 0
  fi
  if command -v repowise >/dev/null 2>&1; then command -v repowise; return 0; fi
  if [ -x "$HOME/.local/repowise-venv/bin/repowise" ]; then
    printf '%s\n' "$HOME/.local/repowise-venv/bin/repowise"
    return 0
  fi
  return 1
}

report_coverage_ingest() {
  local rw="$1"
  shift
  : >"$OUT/coverage-ingest.log"
  if [ ! -f "$ROOT/.repowise/config.yaml" ]; then
    "$rw" init --no-editor-setup >>"$OUT/coverage-ingest.log" 2>&1
  fi
  "$rw" coverage add "$@" >>"$OUT/coverage-ingest.log" 2>&1
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    printf '%s\n' "coverage add exited $rc — .repowise/config.yaml present does not mean the index exists or knows this worktree; running 'repowise init --no-editor-setup' once and retrying the same ingest" >>"$OUT/coverage-ingest.log"
    "$rw" init --no-editor-setup >>"$OUT/coverage-ingest.log" 2>&1
    "$rw" coverage add "$@" >>"$OUT/coverage-ingest.log" 2>&1
    rc=$?
  fi
  return "$rc"
}
