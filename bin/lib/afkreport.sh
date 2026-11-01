# afkreport.sh — the deterministic run-end report appended to the human log (#181).
#
# Owner: the AFK launcher's post-run moment (bin/afk.sh, after both stream
# chains drain — the human log is quiescent, so the banners append cleanly
# even though two tee chains shared the file; interleave-safety is the
# CALLER's duty, never this module's).
#
# What it owns (#181 D1): issue attribution derived from git facts alone —
# the launcher pins the run base (HEAD of the host branch at launch) before
# the child starts, and at run end parses the synced commit subjects
# `#<number>:` out of `git log <base>..<hostbranch>`. Sync is patch-based and
# replays subjects verbatim (afksync.sh), so the subjects the agent wrote are
# the subjects that arrive — the parser never guesses. The tracker state
# (#181 D2) is an `gh` enrichment only: a failed, unauthenticated or hung
# query degrades to the literal value "tracker unavailable" and is never a
# failure path. The agent's own markers (#179) stay best-effort enrichment:
# this report is what makes issue boundaries deterministic even when the
# agent prints no marker at all.
#
# Banner grammar: the same four-line block afklog.awk uses — blank, ━×55
# rule, event line, rule, blank — appended to the human log with no ANSI.
#
# Contract: best-effort, never fatal. Every fallible step is guarded; the
# module returns 0 from every entry point. Callers run `set -euo pipefail`.

# ━×55 — the decorator's rule, rebuilt here so the appended blocks match.
AFKREPORT_RULE=""
_afkreport_rule_init() {
  local i
  for ((i = 0; i < 55; i++)); do AFKREPORT_RULE="${AFKREPORT_RULE}━"; done
  return 0
}
_afkreport_rule_init

afkreport_banner() { # $1 = event line, $2 = log file
  printf '\n%s\n%s\n%s\n\n' "$AFKREPORT_RULE" "$1" "$AFKREPORT_RULE" >> "$2"
  return 0
}

# Pin the sync base BEFORE the child starts (#181): sets AFKREPORT_BASE (the
# host branch's HEAD — the commit range every later run must not re-report)
# and AFKREPORT_HOSTBRANCH (the branch the sync merges to). Best-effort: an
# unreadable HEAD yields empty globals and the report degrades to the
# "sync outcome unknown" wording. Never fails the launcher.
afkreport_pin_base() {
  AFKREPORT_BASE="$(git rev-parse HEAD 2>/dev/null)" || AFKREPORT_BASE=""
  AFKREPORT_HOSTBRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" || AFKREPORT_HOSTBRANCH=""
  return 0
}

# Tracker state for one issue. Prints exactly one of:
#   closed | still open | tracker unavailable
# Bounded: gh gets AFKREPORT_GH_TIMEOUT seconds (default 10) via a
# background watchdog, so a hung credential helper cannot wedge the run end.
afkreport_gh_state() { # $1 = issue number; prints the raw gh state
  local n="$1" tmp out rc=0
  tmp="$(mktemp "${TMPDIR:-/tmp}/afkreport-gh.XXXXXX")" || return 1
  gh issue view "$n" --json state --jq .state >"$tmp" 2>/dev/null &
  local gpid=$!
  # The watchdog's stdio is detached: an orphaned `sleep` must never hold the
  # caller's command-substitution pipe open (that would stall the report for
  # the full timeout even when gh answered instantly).
  ( sleep "${AFKREPORT_GH_TIMEOUT:-10}" && kill "$gpid" 2>/dev/null ) >/dev/null 2>&1 &
  local kpid=$!
  wait "$gpid" || rc=$?
  kill "$kpid" 2>/dev/null || true
  wait "$kpid" 2>/dev/null || true
  if [[ "$rc" -eq 0 ]]; then
    out="$(cat "$tmp" 2>/dev/null)"
    rm -f "$tmp"
    printf '%s' "$out"
    return 0
  fi
  rm -f "$tmp"
  return 1
}

afkreport_tracker_state() { # $1 = issue number; prints the field value
  local out
  command -v gh >/dev/null 2>&1 || { printf 'tracker unavailable'; return 0; }
  if out="$(afkreport_gh_state "$1")" && [[ -n "$out" ]]; then
    case "$out" in
      CLOSED) printf 'closed' ;;
      OPEN) printf 'still open' ;;
      *) printf 'tracker unavailable' ;;
    esac
    return 0
  fi
  printf 'tracker unavailable'
  return 0
}

# The run-end report. Appends to the log given in $3:
#   - one close banner per issue with `#<n>:`-prefixed commits among the
#     synced subjects, carrying tracker state, sync outcome (commit count and
#     target branch), and the short hashes + subjects;
#   - one summary banner: the touched-issue list (with "→ blocked" flags for
#     issues the tracker still shows open), or — when no subject carries the
#     `#<n>:` convention — the explicit "issue attribution unavailable" line
#     with the sync outcome alongside (AC 1/2 of #181: no silence, no crash,
#     no fabricated numbers).
afkreport_emit() { # $1 = base sha, $2 = host branch, $3 = log file
  local base="$1" hostbranch="${2:-HEAD}" log="$3"
  local sha sha7 subj num recs="" nums="" states="" n k word clist state item items=""
  local count=0

  # Collect synced commits and attribute them. Records are TAB-separated
  # (sha7, subject) per issue line; attribution is exact (field 1), display
  # degradation on a pathological tab-bearing subject is cosmetic only.
  if [[ -n "$base" ]]; then
    while IFS= read -r sha; do
      [[ -n "$sha" ]] || continue
      count=$((count + 1))
      subj="$(git show -s --format=%s "$sha" 2>/dev/null)" || subj=""
      sha7="$(git rev-parse --short "$sha" 2>/dev/null)" || sha7="${sha:0:7}"
      case "$subj" in
        "#"[0-9]*": "*|"#"[0-9]*":")
          num="${subj%%:*}"; num="${num#\#}"
          case "$num" in *[!0-9]*|"") continue ;; esac
          recs="${recs}${num}	${sha7}	${subj}
"
          # Exact whole-line membership (#182) — a prefix probe lets #23 shadow #2.
          if ! printf '%s\n' "$nums" | grep -Fxq -- "$num"; then
            nums="$nums
$num"
          fi
          ;;
      esac
    done < <(git rev-list --reverse "$base..HEAD" 2>/dev/null)
  fi

  if [[ -z "$base" ]]; then
    afkreport_banner "■ RUN END — issue attribution unavailable · sync outcome unknown (run base unavailable)" "$log"
    return 0
  fi

  if [[ "$count" -eq 0 ]]; then
    # #261: a refused boundary leaves this run's commits on afk/staging —
    # the report says so (never the false "nothing to sync", which
    # contradicted the repair block and went stale after a manual
    # reconcile) and attributes the staged work from its subjects. The
    # true-zero wording fires only when the staging branch holds nothing
    # ahead of the host branch either.
    if afkreport_has_staged "$hostbranch"; then
      afkreport_emit_staged "$hostbranch" "$log"
      return 0
    fi
    afkreport_banner "■ RUN END — issue attribution unavailable · sync outcome: nothing to sync (no agent commits reached $hostbranch)" "$log"
    return 0
  fi

  # Per-issue close banners, in first-appearance order. Tracker states are
  # queried once per issue here and cached for the summary below (each query
  # is bounded, but never paid twice).
  while IFS= read -r n; do
    [[ -n "$n" ]] || continue
    state="$(afkreport_tracker_state "$n")"
    states="${states}${n}	${state}
"
    clist="$(printf '%s' "$recs" | awk -F'	' -v n="$n" '$1 == n { if (out != "") out = out ", "; out = out $2 " \"" $3 "\"" } END { print out }')"
    k="$(printf '%s' "$recs" | awk -F'\t' -v n="$n" '$1 == n' | grep -c . || true)"
    [[ "$k" -eq 1 ]] && word="commit" || word="commits"
    # #260 re-key: the launcher closes issues at the landed boundary, so the
    # banner speaks "closed on merge"; a tracker that still shows the issue
    # open after its commits landed is a WARN (the push-straggler check
    # closes it), never a claim.
    if [[ "$state" == "closed" ]]; then
      afkreport_banner "✔ ISSUE #$n closed on merge — $k $word synced to $hostbranch · tracker state: closed · $clist" "$log"
    elif [[ "$state" == "still open" ]]; then
      afkreport_banner "⚠ ISSUE #$n NOT CLOSED — $k $word synced to $hostbranch but the tracker still shows it open; the push-straggler check closes it after the next landing · $clist" "$log"
    else
      afkreport_banner "✔ ISSUE #$n synced to $hostbranch — $k $word · tracker state: $state (closure rides the push-straggler check) · $clist" "$log"
    fi
  done <<<"$nums"

  # Run-end summary. The deterministic source wins over the agent's markers
  # (#181 AC 3): the issue list is derived, never copied from the stream.
  while IFS= read -r n; do
    [[ -n "$n" ]] || continue
    state="$(printf '%s' "$states" | awk -F'	' -v n="$n" '$1 == n { print $2; exit }')"
    if [[ "$state" == "still open" ]]; then
      item="#$n (still open → blocked)"
    else
      item="#$n"
    fi
    if [[ -z "$items" ]]; then items="$item"; else items="$items, $item"; fi
  done <<<"$nums"

  if [[ -n "$nums" ]]; then
    n="$(printf '%s' "$nums" | grep -c . || true)"
    [[ "$n" -eq 1 ]] && word="issue" || word="issues"
    [[ "$count" -eq 1 ]] && cword="commit" || cword="commits"
    afkreport_banner "■ RUN END — $n $word touched: $items · $count $cword synced to $hostbranch" "$log"
  else
    [[ "$count" -eq 1 ]] && cword="commit" || cword="commits"
    afkreport_banner "■ RUN END — issue attribution unavailable (no \"#<n>:\" commit subjects in the synced work) · $count $cword synced to $hostbranch" "$log"
  fi
  return 0
}

# #261 helper: does the staging branch hold commits the host branch lacks?
afkreport_has_staged() { # $1 = host branch
  local branch="afk/staging" c
  git rev-parse -q --verify "$branch" >/dev/null 2>&1 || return 1
  c="$(git rev-list --count "${1:-HEAD}..$branch" 2>/dev/null)" || return 1
  [[ "$c" -gt 0 ]]
}

# The refused-boundary report (#260/#261): attribute the STAGED work (the
# commits the sync could not land) from its `#<n>:` subjects — the same
# exact parser as the landed path — and say "sync refused", never
# "nothing to sync". Tracker states stay best-effort enrichment.
afkreport_emit_staged() { # $1 = host branch, $2 = log file
  local hostbranch="${1:-HEAD}" log="$2" branch="afk/staging"
  local sha sha7 subj num recs="" nums="" n k word word2 clist state
  local count=0 items_n
  while IFS= read -r sha; do
    [[ -n "$sha" ]] || continue
    count=$((count + 1))
    subj="$(git show -s --format=%s "$sha" 2>/dev/null)" || subj=""
    sha7="$(git rev-parse --short "$sha" 2>/dev/null)" || sha7="${sha:0:7}"
    case "$subj" in
      "#"[0-9]*": "*|"#"[0-9]*":")
        num="${subj%%:*}"; num="${num#\#}"
        case "$num" in *[!0-9]*|"") continue ;; esac
        recs="${recs}${num}	${sha7}	${subj}
"
        if ! printf '%s
' "$nums" | grep -Fxq -- "$num"; then
          nums="$nums
$num"
        fi
        ;;
    esac
  done < <(git rev-list --reverse "$hostbranch..$branch" 2>/dev/null)
  while IFS= read -r n; do
    [[ -n "$n" ]] || continue
    state="$(afkreport_tracker_state "$n")"
    clist="$(printf '%s' "$recs" | awk -F'	' -v n="$n" '$1 == n { if (out != "") out = out ", "; out = out $2 " \"" $3 "\"" } END { print out }')"
    k="$(printf '%s' "$recs" | awk -F'	' -v n="$n" '$1 == n' | grep -c . || true)"
    [[ "$k" -eq 1 ]] && word="commit" || word="commits"
    afkreport_banner "◆ ISSUE #$n staged — $k $word on $branch, not yet merged into $hostbranch · tracker state: $state · $clist" "$log"
  done <<<"$nums"
  if [[ -n "$nums" ]]; then
    items_n="$(printf '%s' "$nums" | grep -c . || true)"
    [[ "$items_n" -eq 1 ]] && word="issue" || word="issues"
    [[ "$count" -eq 1 ]] && word2="commit" || word2="commits"
    afkreport_banner "■ RUN END — sync refused: $items_n $word staged on $branch ($count $word2, recovery guide above) — nothing reached $hostbranch yet" "$log"
  else
    [[ "$count" -eq 1 ]] && word2="commit" || word2="commits"
    afkreport_banner "■ RUN END — sync refused: $count $word2 staged on $branch (no \"#<n>:\" subjects; recovery guide above) — nothing reached $hostbranch yet" "$log"
  fi
  return 0
}

# The sync-failed run-end line (#181 R3): the human log states the failure
# deterministically — the recovery guide itself stays on the terminal only.
afkreport_sync_failed() { # $1 = preserved branch, $2 = host branch, $3 = log
  afkreport_banner "■ RUN END — sync failed: nothing reached ${2:-HEAD} · issue attribution unavailable · agent branch preserved: $1 (recovery guide on the terminal)" "$3"
  return 0
}
