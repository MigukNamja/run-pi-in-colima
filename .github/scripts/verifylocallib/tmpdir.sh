resolve_tmpdir() {
  local out dir ceiling rc=0
  command -v node >/dev/null 2>&1 || return 0
  [ -f "$VL_DIR/suite-tmpdir.mjs" ] || return 0
  if git -C "$ROOT" check-ignore -q tmp/gate-scratch.log 2>/dev/null; then
    mkdir -p "$ROOT/tmp" 2>/dev/null
    out="$(node "$VL_DIR/suite-tmpdir.mjs" --resolve 2>>"$ROOT/tmp/gate-scratch.log")" || rc=$?
  else
    out="$(node "$VL_DIR/suite-tmpdir.mjs" --resolve)" || rc=$?
  fi
  if [ "$rc" -ne 0 ]; then
    mkdir -p "$ROOT/tmp" 2>/dev/null
    printf '%s\n' "verify-local: no directory can execute files" > "$ROOT/tmp/environment-failure"
    printf '%s\n' "verify-local: ENVIRONMENT FAILURE: no directory can execute files; not a code failure, do not repair" >&2
    return 75
  fi
  dir="$(printf '%s\n' "$out" | sed -n 1p)"
  ceiling="$(printf '%s\n' "$out" | sed -n 's/^GIT_CEILING_DIRECTORIES=//p')"
  export TMPDIR="$dir"
  [ -z "$ceiling" ] || export GIT_CEILING_DIRECTORIES="$ceiling"
}
