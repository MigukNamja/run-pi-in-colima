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
# mode=console (#263) — the CONSOLE filter, the launcher's fourth stage. The
# human log keeps every byte (its decorators run upstream of this stage); this
# mode decides what the TERMINAL shows, and the #263 contract is four signals:
#   1. issue picked        ▶ ISSUE #N : title
#   2. issue closed        ✓/✔/⏸/✘ ISSUE #N …   (both check glyphs — the
#      decorated close banner uses ✓ (U+2713, #193) and the run-end report's
#      synced-issue line uses ✔ (U+2714, afkreport.sh); #261 unifies glyphs)
#   3. one line per error  the guard/rejection 1-liners and the refusal/guide
#                          headers (bounded prefix `==> The AFK run` — NEVER a
#                          bare `^==> `, which is ordinary launcher info)
#   4. run finished        ■ RUN END …
# Everything else is dropped — rules, blanks, ▶ ITERATION, ■ QUEUE DRAINED,
# the `agent branch:` pointer, the `iteration i/N` companion line (dropped by
# design — it is decoration the console never shows), indented guide bodies,
# hint:/fatal: lines, the ◀ rotation pointer. Admission is PREFIX-matched on
# the producers' exact renders above — stateless: no variable is read or
# written, so the same input yields the same output on every invocation. A
# stage wired with this mode but missing -v titlemap is correct: titles never
# enter here (the banner payload lines already carry them upstream). Fail-open
# posture (the launcher's job, #263): a missing or failing stage degrades to
# an unfiltered console — verbose, never silent.
#
# Known shapes → banner (blank line, ━×55 rule, payload line(s), rule, blank):
#   ^Iteration i/N$                                      (runner heartbeat —
#     → "▶ ITERATION i/N"  deterministic, present even when the agent
#       forgets its tokens: the model can never leave the log boundary-blind;
#       also remembered as the iteration counter the next issue-start banner
#       carries, #193)
#   ^Agent signaled completion after N iteration(s).$    (runner end line →
#     "■ QUEUE DRAINED — …")
#   ^AFK▶ #N [model title]$  → "iteration i/N" (when a heartbeat has been
#   ^AFK✔ #N …               →  seen) + "▶ ISSUE #N : <title>"     agent
#   ^AFK⏸ #N …               →  "⏸ ISSUE #N : <title> — commented, skipped"
#   ^AFK✘ #N …               →  "✘ ISSUE #N : <title>"                markers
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
# Marker titles come from the TRACKER, not the model (#193): the live run
# proved the model can fuse its marker into the next sentence (no trailing
# newline), so a prefix-anchored match once rendered five sentences of prose
# inside a banner. The ONLY trusted payload in a marker line is the issue
# number — robust even in a run-on line — and the launcher passes
# `-v titlemap=<path>`: a number→title map it best-effort fetched from the
# same queue the agent picks from. Resolution per marker:
#   map hit        → the tracker title, verbatim; the polluted remainder of
#                    the line is NEVER rendered, ever.
#   map miss       → ▶ keeps the model text TRUNCATED at the first sentence
#                    terminator (". " or ": ") or 72 chars, whichever first,
#                    plus a visible "[title unresolved]" note (no mid-word
#                    junk without it); ✔/⏸/✘ render just "[title unresolved]"
#                    — their model tail is only the status word, never a
#                    title, so there is nothing trustworthy to show.
# A missing map file (gh hiccup, no tracker) simply misses: fallback path.
#
# Style (#179 decisions): Unicode rules, NO ANSI color anywhere — the file is
# read with tail -F, less, and editors alike. POSIX/BSD awk only (the host is
# macOS): no gawk-isms, and fflush() after every print so tail -F is live —
# an awk in a pipe is block-buffered by default and would trickle.
# BUT (#253): fflush() only mid-stream-flushes on awk families that implement
# it — the one-true/BSD awk and gawk do; mawk (Debian/Ubuntu default) does
# NOT: it holds pipe-buffered output until EOF even with explicit fflush(),
# which silently de-livened every chain this program decorates. The launcher
# resolves this at launch (AFKLOG_AWK_W): on a mawk host it invokes this
# program as `awk -W interactive …` (mawk's line-buffering -W word), else
# plain `awk`. This program stays invocation-agnostic; keep the fflush() —
# it is what the non-mawk awk families honor.
function emit(s)  { print s; fflush() }
function banner(t){ emit(""); emit(RULE); emit(t); emit(RULE); emit("") }
function flushp() { # a stashed branch pointer the tail-f line never joined —
                    # flush deterministically before the next known shape
  if (pending) { emit("  agent branch: " pending_branch); pending_branch = ""; pending = 0 }
}
function resolved(num, tail) { # the tracker title, or the #193 fallback
  if (num in tm) return tm[num]
  if (tail == "") return "[title unresolved]"
  cut = index(tail, ". ")
  q = index(tail, ": ")
  if (q > 0 && (cut == 0 || q < cut)) cut = q
  if (cut == 0) cut = length(tail) + 1   # no terminator — cap below decides
  if (cut - 1 > 72) cut = 73             # 72 chars beats a far terminator
  if (cut > 1) return substr(tail, 1, cut - 1) " [title unresolved]"
  return "[title unresolved]"            # terminator at the start — junk only
}

BEGIN {
  RULE = ""
  for (i = 0; i < 55; i++) RULE = RULE "━"
  selmode = (mode == "select")   # #186: file-tail mode — banners only, firehose dropped
  lastiter = ""                  # last-seen heartbeat counter (#193 start banner)
  if (titlemap != "") {          # the launcher's number→title map (#193)
    while ((getline line < titlemap) > 0) {
      p = index(line, "\t")
      if (p > 1) tm[substr(line, 1, p - 1)] = substr(line, p + 1)
    }
    close(titlemap)
  }
}

# mode=console (#263): admit the four signals by prefix, drop everything
# else. Placed FIRST after BEGIN so no other rule can fire in this mode.
mode == "console" {
  if (index($0, "▶ ISSUE ") == 1 || index($0, "✓ ISSUE ") == 1 || \
      index($0, "✔ ISSUE ") == 1 || index($0, "⏸ ISSUE ") == 1 || \
      index($0, "✘ ISSUE ") == 1 || index($0, "■ RUN END ") == 1 || \
      index($0, "==> The AFK run") == 1 || index($0, "AFK guard: ") == 1 || \
      index($0, "AFK run rejected: ") == 1) { print; fflush() }
  next
}

# Runner heartbeat — the deterministic boundary. toupper keeps the source's
# numbers while shouting the shape: "▶ ITERATION 3/20". Remembered for the
# next issue-start banner (#193).
/^Iteration [0-9]+\/[0-9]+$/ {
  flushp()
  lastiter = $0; sub(/^Iteration /, "", lastiter)
  banner("▶ " toupper($0))
  next
}

# Runner end line — the queue drained before maxIterations.
/^Agent signaled completion after [0-9]+ iteration\(s)\.$/ {
  flushp()
  banner("■ QUEUE DRAINED — " tolower(substr($0, 1, 1)) substr($0, 2))
  next
}

# Agent markers (#193 grammar): the number is the trusted payload — matched
# by prefix so a run-on line (no trailing newline, fused prose) still binds;
# everything after it is untrusted and NEVER rendered when the map hits.
/^AFK▶ #[0-9]+/ {
  flushp()
  num = $0; sub(/^AFK▶ #/, "", num); sub(/[ \t].*$/, "", num)
  tail = $0; sub(/^AFK▶ #[0-9]+[ \t]*/, "", tail)
  payload = "▶ ISSUE #" num " : " resolved(num, tail)
  if (lastiter != "") payload = "iteration " lastiter "\n" payload
  banner(payload)
  next
}
/^AFK✔ #[0-9]+/ {
  flushp()
  num = $0; sub(/^AFK✔ #/, "", num); sub(/[ \t].*$/, "", num)
  banner("✓ ISSUE #" num " : " ((num in tm) ? tm[num] : "[title unresolved]"))
  next
}
/^AFK⏸ #[0-9]+/ {
  flushp()
  num = $0; sub(/^AFK⏸ #/, "", num); sub(/[ \t].*$/, "", num)
  banner("⏸ ISSUE #" num " : " ((num in tm) ? tm[num] : "[title unresolved]") " — commented, skipped")
  next
}
/^AFK✘ #[0-9]+/ {
  flushp()
  num = $0; sub(/^AFK✘ #/, "", num); sub(/[ \t].*$/, "", num)
  banner("✘ ISSUE #" num " : " ((num in tm) ? tm[num] : "[title unresolved]"))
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
