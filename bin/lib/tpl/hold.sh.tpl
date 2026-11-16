#!/bin/sh
# sandcastle-hold.sh - the sandbox image CMD (issue #225, ADR-0013): PID 1
# that holds the container open and, on SIGTERM (docker stop), logs the
# tailnet node out BEFORE the container dies - immediate ephemeral-node
# removal instead of the ~30-60 min passive window. Best effort and
# time-bounded (D6): the 6s bound sits under docker stop (the runner
# passes no -t: 10s default grace, the backstop SIGKILL). A timeout or
# a missing ts-trial degrades to the passive window, never to a hung
# stop. Deaths no signal reaches (docker kill, OOM, VM poweroff) also
# ride the passive window.
term() {
  trap - TERM INT
  if command -v ts-trial >/dev/null 2>&1; then
    timeout 6 ts-trial teardown >/dev/null 2>&1 || true
  fi
  exit 0
}
trap term TERM INT
# The hold must be interruptible: wait returns the moment a trapped
# signal arrives, while a foreground sleep would defer the trap until
# it exits. As PID 1 this shell also reaps adopted orphans (e.g. a
# killed tailscaled), keeping the ts-trial pidfile guard honest (#225).
sleep infinity &
wait "$!"
