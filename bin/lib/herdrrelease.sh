# herdrrelease.sh — Herdr release-on-exit for bin/tui.sh (issue #42, M2),
# extracted so tests can exercise it offline: test/herdrrelease.test.mjs.
#
# History: #20 moved the release to the shell because the TUI's ctrl+c
# teardown kills the node process in a way that skips every JS handler, and
# put `trap ':' INT` around the TUI command so the launcher survives ctrl+c.
# But the release call sat on the line AFTER the TUI command in a
# `set -euo pipefail` script — a TUI that exited non-zero (crash, agent
# error, any 128+n other than the trap-covered INT) aborted the script
# first, skipping the release and leaving the pane classified busy until
# Herdr's backup cleanup (#42).
#
# Contract: the release runs on EVERY exit path (clean, non-zero, ctrl+c),
# is fail-open (its own failure never changes the launcher's outcome), and
# the launcher's exit status still reflects the TUI's outcome. The seq stays
# in the shell seq space (*1000+1000, always above the bridge's Date.now()
# ms seqs for the same source). Caller context: bin/tui.sh with
# `set -euo pipefail`, herdr on PATH (already gated by the caller), the
# function called as the launcher's last command so its return value is the
# launcher's exit status.

run_with_herdr_release() {
  local pane_id="$1"; shift
  trap ':' INT    # #20: let this shell survive the ctrl+c that kills the TUI
  set +e          # M2: a non-zero TUI exit must not abort before the release
  "$@"
  local rc=$?     # expand BEFORE local runs — a separate `local rc` line would clobber $?
  set -e
  herdr pane release-agent "$pane_id" --source custom:pi-colima --agent pi \
    --seq "$(( $(date +%s) * 1000 + 1000 ))" >/dev/null 2>&1 || true
  return "$rc"
}
