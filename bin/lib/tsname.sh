# tsname.sh — the #242 tailnet-name label sanitizer: ONE owner for both
# launchers (the #170 culture — the entrypoint's POSIX-sh copy is the
# enforcement floor, and test/tsname.test.mjs runs the differential matrix
# that keeps the two identical in behavior). Sourced by bin/tui.sh and
# bin/afk.sh; the installer ships it next to the launchers
# (SHIPMANIFEST_ENTRIES).
#
# tsname_sanitize LABEL
#   Prints the sanitized label on stdout: lowercased; every run of
#   characters outside [a-z0-9] becomes ONE hyphen; leading/trailing hyphens
#   trimmed; truncated to the FIRST 4 CHARACTERS; any trailing hyphen the cut
#   leaves re-trimmed ("a b c" -> "a-b-c" -> "a-b"). Returns 1 when nothing
#   survives — the caller refuses (#126 posture: fail closed with a named
#   fix) — and 0 otherwise. LC_ALL=C throughout: byte-class-only matching,
#   identical behavior on every host locale (the differential test depends
#   on it). Sanitize-don't-refuse (decided 2026-10-31, #242): the caller
#   normalizes and echoes what it will use; refusal is reserved for input
#   that sanitizes to empty.
tsname_sanitize() {
  local tsname_out
  tsname_out="$(printf '%s' "$1" \
    | LC_ALL=C tr '[:upper:]' '[:lower:]' \
    | LC_ALL=C sed -e 's/[^a-z0-9]\{1,\}/-/g' -e 's/^-*//' -e 's/-*$//' \
    | LC_ALL=C cut -c1-4 \
    | LC_ALL=C sed -e 's/-$//')" || return 1
  printf '%s\n' "$tsname_out"
  [[ -n "$tsname_out" ]]
}
