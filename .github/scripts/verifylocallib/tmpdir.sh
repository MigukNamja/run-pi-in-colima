resolve_tmpdir() {
  local dir rc=0
  command -v node >/dev/null 2>&1 || return 0
  [ -f "$VL_DIR/suite-tmpdir.mjs" ] || return 0
  dir="$(node "$VL_DIR/suite-tmpdir.mjs" --resolve)" || rc=$?
  if [ "$rc" -ne 0 ]; then
    mkdir -p "$ROOT/tmp" 2>/dev/null
    printf '%s\n' "verify-local: no executable temp directory with enough free space" > "$ROOT/tmp/environment-failure"
    printf '%s\n' "verify-local: ENVIRONMENT FAILURE: no executable temp directory with enough free space; not a code failure, do not repair" >&2
    return 75
  fi
  export TMPDIR="$dir"
}
