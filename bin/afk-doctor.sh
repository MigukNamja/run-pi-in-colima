#!/usr/bin/env bash
set -euo pipefail

AFKDOCTOR_SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$AFKDOCTOR_SELF/.." && pwd)"
cd "$REPO_ROOT"

PIN=.sandcastle/afk-scheduler.pin
LOGDIR=.sandcastle/logs
CACHE=$LOGDIR/afk-doctor.line
PROBE=bin/afk.sh

PIN_KIND=""
PIN_LABEL=""
PIN_PLIST=""
PIN_CRON=""
AFKDOCTOR_PIN_BAD=""

RES_KIND=""
RES_TARGET=""
RES_UNPINNED=0
RES_DOWN=""

PROBE_RC=0
PROBE_TIMED_OUT=0
PROBE_TIMEOUT_S=5
PROBE_OUT=""
PROBE_ERR=""

CACHE_LINE=""

WIRE_N=0
WIRE_MENU=""
WIRE_SPECS=""
WIRE_SEL=0

AFKDOCTOR_LIB="$REPO_ROOT/bin/lib/afkdoctorlib"
source "$AFKDOCTOR_LIB/common.sh"
source "$AFKDOCTOR_LIB/pin.sh"
source "$AFKDOCTOR_LIB/launchd.sh"
source "$AFKDOCTOR_LIB/cron.sh"
source "$AFKDOCTOR_LIB/age.sh"
source "$AFKDOCTOR_LIB/resolve.sh"
source "$AFKDOCTOR_LIB/probe.sh"
source "$AFKDOCTOR_LIB/autolock.sh"
source "$AFKDOCTOR_LIB/check.sh"
source "$AFKDOCTOR_LIB/hook.sh"
source "$AFKDOCTOR_LIB/wire.sh"

afkdoctor_help() {
  printf '%s\n' \
"bin/afk-doctor.sh — one printed line about the AFK queue, every prompt (issue #355).

usage:
  bin/afk-doctor.sh check            resolve the scheduler, run the launch preflight probe,
                                     print exactly one stdout line; exit 0 OK, 1 DOWN or
                                     BLOCKED, 2 not a scheduler host
  bin/afk-doctor.sh check automation-lock [--state-dir <dir>]
                                     read-only: OK, UNKNOWN (exit 0) or WEDGED (exit 1) when the
                                     cockpit poller's lease is stale (#1717); also folded into check
  bin/afk-doctor.sh wire             interactive wizard: pin the discovered scheduler, offer the
                                     zsh prompt hook, print the evidence runbook
  bin/afk-doctor.sh wire --unwire    remove the hook block this wizard added (backup is kept)
  bin/afk-doctor.sh -h | --help      this help

check is pin-authoritative: the pin (.sandcastle/afk-scheduler.pin) says which
mechanism owns the queue and discovery is only a cross-check, so a stale pin
degrades to DOWN with a re-wire remedy, never to a false OK. check never
re-enables anything and never runs the scheduler's commands: the remedy in the
line is the owner's job. An OK is cached (AFK_DOCTOR_TTL_SECONDS, default
600s); DOWN and BLOCKED are always re-evaluated. The preflight probe is
bounded (AFK_DOCTOR_PROBE_TIMEOUT, default 5s; a timeout is BLOCKED, a hang
is never a pass)."
}

case "${1:-check}" in
  check)
    afkdoctor_cmd_check "${@:2}"
    ;;
  wire)
    afkdoctor_cmd_wire "${2:-}"
    ;;
  -h|--help|help)
    afkdoctor_help
    ;;
  *)
    afkdoctor_die "unknown command '${1:-}' — re-run bin/afk-doctor.sh --help for the usage."
    ;;
esac
