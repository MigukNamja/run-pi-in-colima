
run_with_herdr_release() {
  local pane_id="$1"; shift
  trap ':' INT
  set +e
  "$@"
  local rc=$?
  set -e
  herdr pane release-agent "$pane_id" --source custom:pi-colima --agent pi \
    --seq "$(( $(date +%s) * 1000 + 1000 ))" >/dev/null 2>&1 || true
  return "$rc"
}
