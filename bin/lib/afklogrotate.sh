
AFKLOGROTATE_KEEP=10

afklogrotate_rotate() {
  local log="$1" dir ts target n
  [[ -f $log && -s $log ]] || return 0
  dir="$(dirname "$log")"
  ts="$(date +%Y%m%d-%H%M%S)"
  target="$dir/afk-$ts.log"
  n=1
  while [[ -e $target ]]; do
    n=$((n + 1))
    target="$dir/afk-$ts-$n.log"
  done
  mv -- "$log" "$target" \
    || { warn "afklogrotate: could not archive $log — it keeps the finished run's content (the next launch's truncation repairs it)"; return 1; }
  printf '%s\n' "◀ previous run archived to $(basename "$target") at $(date '+%Y-%m-%dT%H:%M:%S%z')" > "$log" \
    || { warn "afklogrotate: archived to $target but the pointer line failed — the next launch's truncation repairs the log"; return 1; }
  printf '%s\n' "$target"
  return 0
}

afklogrotate_prune() {
  local dir="$1" keep="${2:-$AFKLOGROTATE_KEEP}" f total=0 old=0
  for f in "$dir"/afk-*.log; do
    [[ -e $f ]] || continue
    total=$((total + 1))
  done
  if (( total <= keep )); then return 0; fi
  old=$((total - keep))
  for f in "$dir"/afk-*.log; do
    [[ -e $f ]] || continue
    if (( old <= 0 )); then break; fi
    rm -f -- "$f" \
      || { warn "afklogrotate: could not prune $f — retention may exceed $keep archives"; return 1; }
    old=$((old - 1))
  done
  return 0
}

afklogrotate_run() {
  local rc=0
  afklogrotate_rotate "$1" >/dev/null || rc=$?
  afklogrotate_prune "$(dirname "$1")" >/dev/null || rc=$?
  [[ $rc -eq 0 ]] || warn "afklogrotate: rotating or pruning $1 did not complete (rc $rc)"
  return 0
}
