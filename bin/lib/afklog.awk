# afklog.awk — decorate the AFK run stream for a human tailing the log (#179).
#
# Two modes (#186). Both know the same shapes and emit the same banner
# grammar; they differ ONLY on unknown lines.
#
# Default (no mode variable) — PASS-THROUGH filter, the child-stream contract.
# Owner: the decorator pass bin/afk.sh pipes the child's streams through.
# Every line this program does not recognize is emitted BYTE-IDENTICAL —
# decoration only ever ADDS lines around known shapes, never rewrites one.
# That is what keeps the other two sinks safe: the raw capture afksync_scan
# greps (#158/#162) and the runner's own main-sandcastle-*.log evidence file
# are separate, untouched sinks, and a signature can never be mangled by a
# banner.
#
# mode=select (#186) — SELECT filter for the launcher's tail of the runner's
# per-run log. With file logging (the run() default) the shapes below are
# written into main-sandcastle-*.log, NOT onto the child's stdout — so the
# launcher tails that file through this mode once the startup pair names it.
# The per-run log is the full firehose (status lines, tool calls, prose
# paragraphs), so unknown lines are DROPPED: only the banner shapes may reach
# the human log from the file tail. The pass-through contract above is a
# child-stream contract and stays untouched for the capture/tee chains; the
# startup-pair rewrite is likewise child-stream-only and never fires here.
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
#   ^\[Agent\] Started on branch <branch>$  +  ^  tail -f <path>$  (runner
#     startup pair, printFileDisplayStartup — #181 R4) → ONE pointer line
#     "  agent branch: <branch> · raw run log: tail -F <path>". The launcher
#     cannot know the random-suffix branch pre-run, so the decorator owns the
#     rewrite; the raw capture keeps both lines byte-identical (separate
#     sink, tee-before-awk). A drifted shape — a lone half of the pair, ANSI
#     codes, different wording — degrades to byte-identical pass-through,
#     never a crash.
#
# Style (#179 decisions): Unicode rules, NO ANSI color anywhere — the file is
# read with tail -F, less, and editors alike. POSIX/BSD awk only (the host is
# macOS): no gawk-isms, and fflush() after every print so tail -F is live —
# an awk in a pipe is block-buffered by default and would trickle.
function emit(s)  { print s; fflush() }
function banner(t){ emit(""); emit(RULE); emit(t); emit(RULE); emit("") }
function flushp() { # a stashed branch pointer the tail-f line never joined —
                    # flush deterministically before the next known shape
  if (pending) { emit("  agent branch: " pending_branch); pending_branch = ""; pending = 0 }
}

BEGIN {
  RULE = ""
  for (i = 0; i < 55; i++) RULE = RULE "━"
  selmode = (mode == "select")   # #186: file-tail mode — banners only, firehose dropped
}

# Runner heartbeat — the deterministic boundary. toupper keeps the source's
# numbers while shouting the shape: "▶ ITERATION 3/20".
/^Iteration [0-9]+\/[0-9]+$/ {
  flushp()
  banner("▶ " toupper($0))
  next
}

# Runner end line — the queue drained before maxIterations.
/^Agent signaled completion after [0-9]+ iteration\(s\)\.$/ {
  flushp()
  banner("■ QUEUE DRAINED — " tolower(substr($0, 1, 1)) substr($0, 2))
  next
}

# Agent markers (best-effort by design — see GLOSSARY.md "AFK marker"):
# split number and title off the token line rather than trusting spacing.
/^AFK▶ #[0-9]+/ {
  flushp()
  num = $0; sub(/^AFK▶ #/, "", num); sub(/[ \t].*$/, "", num)
  title = $0; sub(/^AFK▶ #[0-9]+[ \t]*/, "", title)
  banner("▶ ISSUE #" num " — " title)
  next
}
/^AFK✔ #[0-9]+ closed/ {
  flushp()
  s = $0; sub(/^AFK✔ /, "", s); sub(/^#/, "✔ ISSUE #", s); sub(/ closed/, " CLOSED", s)
  banner(s)
  next
}
/^AFK⏸ #[0-9]+ blocked/ {
  flushp()
  s = $0; sub(/^AFK⏸ /, "", s); sub(/^#/, "⏸ ISSUE #", s); sub(/ blocked/, " BLOCKED — commented, skipped", s)
  banner(s)
  next
}

# Runner startup noise (#181 R4): the upstream runner announces the sandbox
# branch and the raw log path on stdout (plain bytes when piped — styleText
# no-ops on a non-TTY). Both lines are navigability noise for the human log;
# they are stashed and rewritten into a single deterministic pointer line.
# Piped through: the lines arrive adjacent (sequential writes, same fd).
/^\[Agent\] Started on branch [^ \t]+$/ && !selmode {
  if (pending) { emit("  agent branch: " pending_branch); pending_branch = "" }
  pending_branch = $0; sub(/^\[Agent\] Started on branch /, "", pending_branch)
  pending = 1
  next
}
/^  tail -f [^ \t]/ && !selmode {
  if (pending) {
    path = $0; sub(/^  tail -f /, "", path)
    emit("  agent branch: " pending_branch " · raw run log: tail -F " path)
    pending_branch = ""; pending = 0
    next
  }
}

# Everything else: byte-identical pass-through — flushing a pending branch
# pointer first when the tail-f line never arrived (drifted stream: still
# deterministic, still no crash). Select mode (#186) drops the line instead:
# the per-run log's firehose never reaches the human log.
{
  if (pending) { emit("  agent branch: " pending_branch); pending_branch = ""; pending = 0 }
  if (!selmode) { print; fflush() }
}
