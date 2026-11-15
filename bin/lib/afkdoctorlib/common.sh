afkdoctor_die() {
  printf '%s\n' "ERROR: $*" >&2
  exit 2
}

afkdoctor_host_guard() {
  if ! command -v launchctl >/dev/null 2>&1 && ! command -v crontab >/dev/null 2>&1; then
    printf '%s\n' "AFK doctor: host-only — no launchctl and no crontab on this machine; the AFK scheduler lives on the macOS host only."
    exit 2
  fi
}
