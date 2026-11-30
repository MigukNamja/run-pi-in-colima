trusted_modules() {
  grep -ohE '(\$\{?src\}?|tmp/trusted/afk-run/src)/[A-Za-z0-9_./-]+\.mjs' "$1" | sed -E 's#^(\$\{?src\}?|tmp/trusted/afk-run/src)/##' | sort -u
}

preflight_running_gate() {
  local src="$1" m
  for m in $(trusted_modules "$SCRIPT_DIR/cezar-gate.sh"); do
    [ -f "$src/$m" ] || gate_die 2 "cezar-gate: the running gate imports $src/$m, absent from the trusted tree; deps must stage the gate and its modules from one revision"
  done
}

preflight_tree_gate() {
  local m missing=""
  for m in $(trusted_modules vito/cezar/cezar-gate.sh); do
    [ -f "afk-run/src/$m" ] || missing="$missing $m"
  done
  [ -z "$missing" ] || gate_die 1 "cezar-gate: this tree's vito/cezar/cezar-gate.sh imports afk-run/src modules the tree does not have:$missing; add them in the same commit"
}

preflight_two_phase() {
  local src="$1" f m missing=""
  for f in vito/cezar/cezar-gate.sh vito/cezar/cezar-repair.sh vito/cezar/afk-ticket.yaml; do
    [ -f "$f" ] || continue
    for m in $(trusted_modules "$f"); do
      [ -f "$src/$m" ] || missing="$missing $f:$m"
    done
  done
  [ -z "$missing" ] || gate_die 1 "cezar-gate: the change names trusted modules absent at the fork point:$missing; the gate reads them from the fork-point tree, so land the new module first and repoint the gate in a second change (two-phase landing)"
}

preflight_note() {
  [ -d tmp/trusted/vito/cezar ] && [ -s tmp/fork.sha ] || return 0
  git diff --quiet "$(cat tmp/fork.sha)" HEAD -- vito/cezar && return 0
  echo "note: vito/cezar changed in this diff; the landing gates run the fork-point copy in tmp/trusted, so this edit takes effect after merge and is exercised only by its own tests"
}

preflight() {
  local src
  src="$(trusted_src)"
  [ -d "$src" ] || return 0
  preflight_running_gate "$src"
  [ -f vito/cezar/cezar-gate.sh ] || return 0
  preflight_tree_gate
  preflight_two_phase "$src"
  preflight_note
}
