trusted_modules() {
  grep -ohE '\$\{?src\}?/[A-Za-z0-9_./-]+\.mjs' "$1" | sed -E 's#^\$\{?src\}?/##' | sort -u
}

preflight() {
  local src m missing=""
  src="$(trusted_src)"
  [ -d "$src" ] || return 0
  for m in $(trusted_modules "$SCRIPT_DIR/cezar-gate.sh"); do
    [ -f "$src/$m" ] || gate_die 2 "cezar-gate: the running gate imports $src/$m, absent from the trusted tree; deps must stage the gate and its modules from one revision"
  done
  [ -f vito/cezar/cezar-gate.sh ] || return 0
  for m in $(trusted_modules vito/cezar/cezar-gate.sh); do
    [ -f "afk-run/src/$m" ] || missing="$missing $m"
  done
  [ -z "$missing" ] || gate_die 1 "cezar-gate: this tree's vito/cezar/cezar-gate.sh imports afk-run/src modules the tree does not have:$missing; add them in the same commit"
  [ -d tmp/trusted/vito/cezar ] && [ -s tmp/fork.sha ] || return 0
  git diff --quiet "$(cat tmp/fork.sha)" HEAD -- vito/cezar && return 0
  echo "note: vito/cezar changed in this diff; the landing gates run the fork-point copy in tmp/trusted, so this edit takes effect after merge and is exercised only by its own tests"
}
