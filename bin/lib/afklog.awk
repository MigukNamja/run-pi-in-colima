function emit(s)  { printf "%s", s "\n"; fflush() }
function banner(t){ emit(""); emit(RULE); emit(t); emit(RULE); emit("") }
function flushp() {
  if (pending) { emit("  agent branch: " pending_branch); pending_branch = ""; pending = 0 }
}
function tmload(   line, p) {
  if (titlemap == "") return
  while ((getline line < titlemap) > 0) {
    p = index(line, "\t")
    if (p > 1) tm[substr(line, 1, p - 1)] = substr(line, p + 1)
  }
  close(titlemap)
}
function known(num) {
  if (!(num in tm)) tmload()
  return (num in tm)
}
function resolved(num, tail) {
  if (known(num)) return tm[num]
  if (tail == "") return "[title unresolved]"
  cut = index(tail, ". ")
  q = index(tail, ": ")
  if (q > 0 && (cut == 0 || q < cut)) cut = q
  if (cut == 0) cut = length(tail) + 1
  if (cut - 1 > 72) cut = 73
  if (cut > 1) return substr(tail, 1, cut - 1) " [title unresolved]"
  return "[title unresolved]"
}

BEGIN {
  RULE = ""
  for (i = 0; i < 55; i++) RULE = RULE "━"
  selmode = (mode == "select")
  lastiter = ""
  tmload()
}

mode == "console" {
  if (index($0, "▶ ISSUE ") == 1 || index($0, "✓ ISSUE ") == 1 || \
      index($0, "✔ ISSUE ") == 1 || index($0, "⏸ ISSUE ") == 1 || \
      index($0, "✘ ISSUE ") == 1 || index($0, "◌ ISSUE ") == 1 || index($0, "■ RUN END ") == 1 || \
      index($0, "==> The AFK run") == 1 || index($0, "==> AFK baseline: ") == 1 || index($0, "==> AFK probe: ") == 1 || index($0, "==> AFK candidate: ") == 1 || \
      index($0, "==> AFK landings: ") == 1 || \
      index($0, "AFK guard: ") == 1 || \
      index($0, "AFK run rejected: ") == 1) { printf "%s", $0 "\n"; fflush() }
  next
}

/^Iteration [0-9]+\/[0-9]+$/ {
  flushp()
  lastiter = $0; sub(/^Iteration /, "", lastiter)
  banner("▶ " toupper($0))
  next
}

/^Agent signaled completion after [0-9]+ iteration[(]s[)][.]$/ {
  flushp()
  banner("■ QUEUE DRAINED — " tolower(substr($0, 1, 1)) substr($0, 2))
  next
}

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
  banner("✓ ISSUE #" num " : " (known(num) ? tm[num] : "[title unresolved]"))
  next
}
/^AFK⏸ #[0-9]+/ {
  flushp()
  num = $0; sub(/^AFK⏸ #/, "", num); sub(/[ \t].*$/, "", num)
  banner("⏸ ISSUE #" num " : " (known(num) ? tm[num] : "[title unresolved]") " — commented, skipped")
  next
}
/^AFK✘ #[0-9]+/ {
  flushp()
  num = $0; sub(/^AFK✘ #/, "", num); sub(/[ \t].*$/, "", num)
  banner("✘ ISSUE #" num " : " (known(num) ? tm[num] : "[title unresolved]"))
  next
}

/^AFK» (▶|✓|⏸|✘|◌) ISSUE #[0-9]+ : / {
  flushp()
  txt = $0; sub(/^AFK» /, "", txt)
  banner(txt)
  next
}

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

{
  if (pending) { emit("  agent branch: " pending_branch); pending_branch = ""; pending = 0 }
  if (!selmode) { printf "%s", $0 "\n"; fflush() }
}
