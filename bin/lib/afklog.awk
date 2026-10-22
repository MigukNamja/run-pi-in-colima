# afklog.awk — decorate the AFK run stream for a human tailing the log (#179).
#
# Owner: the decorator pass bin/afk.sh pipes the child's streams through.
# Contract (pass-through filter): every line this program does not recognize
# is emitted BYTE-IDENTICAL — decoration only ever ADDS lines around known
# shapes, never rewrites one. That is what keeps the other two sinks safe:
# the raw capture afksync_scan greps (#158/#162) and the runner's own
# main-sandcastle-*.log evidence file are separate, untouched sinks, and a
# signature can never be mangled by a banner.
#
# Known shapes → banner (blank line, ━×55 rule, event line, rule, blank):
#   ^Iteration i/N$                                      (runner heartbeat —
#     → "▶ ITERATION i/N"  deterministic, present even when the agent
#       forgets its tokens: the model can never leave the log boundary-blind)
#   ^Agent signaled completion after N iteration(s).$    (runner end line →
#     "■ QUEUE DRAINED — …")
#   ^AFK▶ #N <title>$   → "▶ ISSUE #N — <title>"          agent markers (the
#   ^AFK✔ #N closed$    → "✔ ISSUE #N CLOSED"             prompt owns the
#   ^AFK⏸ #N blocked$   → "⏸ ISSUE #N BLOCKED — commented, skipped"  wording)
#
# Style (#179 decisions): Unicode rules, NO ANSI color anywhere — the file is
# read with tail -F, less, and editors alike. POSIX/BSD awk only (the host is
# macOS): no gawk-isms, and fflush() after every print so tail -F is live —
# an awk in a pipe is block-buffered by default and would trickle.
function emit(s)  { print s; fflush() }
function banner(t){ emit(""); emit(RULE); emit(t); emit(RULE); emit("") }

BEGIN {
  RULE = ""
  for (i = 0; i < 55; i++) RULE = RULE "━"
}

# Runner heartbeat — the deterministic boundary. toupper keeps the source's
# numbers while shouting the shape: "▶ ITERATION 3/20".
/^Iteration [0-9]+\/[0-9]+$/ {
  banner("▶ " toupper($0))
  next
}

# Runner end line — the queue drained before maxIterations.
/^Agent signaled completion after [0-9]+ iteration\(s\)\.$/ {
  banner("■ QUEUE DRAINED — " tolower(substr($0, 1, 1)) substr($0, 2))
  next
}

# Agent markers (best-effort by design — see GLOSSARY.md "AFK marker"):
# split number and title off the token line rather than trusting spacing.
/^AFK▶ #[0-9]+/ {
  num = $0; sub(/^AFK▶ #/, "", num); sub(/[ \t].*$/, "", num)
  title = $0; sub(/^AFK▶ #[0-9]+[ \t]*/, "", title)
  banner("▶ ISSUE #" num " — " title)
  next
}
/^AFK✔ #[0-9]+ closed/ {
  s = $0; sub(/^AFK✔ /, "", s); sub(/^#/, "✔ ISSUE #", s); sub(/ closed/, " CLOSED", s)
  banner(s)
  next
}
/^AFK⏸ #[0-9]+ blocked/ {
  s = $0; sub(/^AFK⏸ /, "", s); sub(/^#/, "⏸ ISSUE #", s); sub(/ blocked/, " BLOCKED — commented, skipped", s)
  banner(s)
  next
}

# Everything else: byte-identical pass-through.
{ print; fflush() }
