step_comments() {
  node comment-gate/src/nocomments.mjs check --base "$BASE"
}

step_secrets() {
  local g
  g="$(find_gitleaks)" || return 3
  "$g" git --redact --log-opts "$BASE..$HEAD_REF" .
}

step_assertions() {
  command -v node >/dev/null 2>&1 || return 3
  node .github/scripts/assertions-gate.mjs --base "$BASE"
}

step_padding() {
  command -v node >/dev/null 2>&1 || return 3
  node .github/scripts/paddinggate.mjs --base "$BASE" --head "$HEAD_REF"
}

step_twins() {
  command -v node >/dev/null 2>&1 || return 3
  local out="$LOG.twins" rc
  local suites="guards/servicefolder-twins.test.mjs guards/shippedmanifest/shippedmanifest.test.mjs guards/shippedmanifest/shippedmanifest-manifest.test.mjs guards/shippedmanifest/shippedmanifest-ship.test.mjs guards/shipmanifest.test.mjs guards/depsmanifest.test.mjs guards/templategolden.test.mjs guards/templategolden-images.test.mjs guards/templategolden-piwork.test.mjs"
  node_test_without_repo node --test $suites > "$out" 2>&1
  rc=$?
  grep -aE '^(not ok|# (tests|pass|fail)) ' "$out" | sed 's/^/   /'
  if [ "$rc" -ne 0 ]; then
    sed -n '/^not ok/,$p' "$out" | tail -n 40 | sed 's/^/   /'
  fi
  return "$rc"
}

VERIFY_HEALTH_BATCH=300

step_health() {
  local rw
  rw="$(find_repowise)" || return 3
  local changed=0 f
  while IFS= read -r -d '' f; do changed=$((changed + 1)); done < <(git diff --name-only -z "$BASE...$HEAD_REF")
  if [ "$changed" -gt "$VERIFY_HEALTH_BATCH" ]; then
    printf '   health ratchet skipped: %s changed files exceed the %s-file limit repowise sets on a two-sided analysis; the touched-file floor judges them in batches\n' "$changed" "$VERIFY_HEALTH_BATCH"
  else
    "$rw" health check "$BASE...$HEAD_REF" --fail-on worsened --fail-at high || return
  fi
  health_floor "$rw"
}

gate_commit_tree() {
  GIT_AUTHOR_NAME=gate GIT_AUTHOR_EMAIL=gate@invalid \
  GIT_COMMITTER_NAME=gate GIT_COMMITTER_EMAIL=gate@invalid \
  git commit-tree "$@"
}

health_touched_list() {
  local f count=0
  git diff --name-only -z "$BASE...$HEAD_REF" > "$1.raw" || return 1
  : > "$1"
  while IFS= read -r -d '' f; do
    git rev-parse -q --verify "$HEAD_REF:$f" >/dev/null 2>&1 || continue
    case "$f" in vito/front-end/*) continue ;; esac
    printf '%s\0' "$f" >> "$1"
    count=$((count + 1))
  done < "$1.raw"
  printf '%s\n' "$count"
}

HEALTH_RULES_PATH=.repowise/health-rules.json

health_rules_blob() {
  local mb
  mb="$(git merge-base "$BASE" "$HEAD_REF" 2>/dev/null)" || mb="$BASE"
  git rev-parse -q --verify "$mb:$HEALTH_RULES_PATH" 2>/dev/null \
    || git rev-parse -q --verify "$HEAD_REF:$HEALTH_RULES_PATH" 2>/dev/null
}

health_floor_base_tree() {
  local rules
  GIT_INDEX_FILE="$1" git read-tree --empty || return 1
  rules="$(health_rules_blob)"
  if [ -n "$rules" ]; then
    GIT_INDEX_FILE="$1" git update-index --add --cacheinfo 100644 "$rules" "$HEALTH_RULES_PATH" || return 1
  fi
  GIT_INDEX_FILE="$1" git write-tree
}

health_floor_add_touched() {
  local f
  while IFS= read -r -d '' f; do
    [ "$f" = "$HEALTH_RULES_PATH" ] && continue
    GIT_INDEX_FILE="$1" git update-index --add --cacheinfo 100644 "$(git rev-parse "$HEAD_REF:$f")" "$f" || return 1
  done < "$2"
}

health_floor_commit() {
  local idx="$1/index" tree empty commit count="$3" base_tree
  base_tree="$(health_floor_base_tree "$idx")" || return 1
  health_floor_add_touched "$idx" "$1/list" || return 1
  tree="$(GIT_INDEX_FILE="$idx" git write-tree)" || return 1
  empty="$(gate_commit_tree "$base_tree" -m gate-empty)" || return 1
  commit="$(gate_commit_tree "$tree" -p "$empty" -m touched-set)" || return 1
  printf '   health floor: %s touched file(s) materialized at %s, judged as %s..%s\n' "$count" "$HEAD_REF" "$empty" "$commit"
  "$2" health check "$empty..$commit" --fail-on introduced --fail-at medium
}

health_floor_split() {
  local f n=0 k=0 d
  while IFS= read -r -d '' f; do
    if [ "$n" -eq 0 ]; then
      k=$((k + 1))
      d="$(mktemp -d "$1/c$k.XXXXXX")" || return 1
    fi
    printf '%s\0' "$f" >> "$d/list"
    n=$((n + 1))
    printf '%s\n' "$n" > "$d/count"
    [ "$n" -ge "$VERIFY_HEALTH_BATCH" ] && n=0
  done < "$1/list"
  return 0
}

health_floor_batches() {
  local d rc=0
  for d in "$1"/c[0-9]*/; do
    [ -d "$d" ] || continue
    health_floor_commit "${d%/}" "$2" "$(<"$d/count")" || rc=$?
    [ "$rc" -eq 0 ] || return "$rc"
  done
  return 0
}

health_floor() {
  local rw="$1" tmpd count rc
  tmpd="$(mktemp -d)" || { printf 'verify-local: health floor cannot create its temp dir: mktemp -d failed\n' >&2; return 1; }
  count="$(health_touched_list "$tmpd/list")" || { rm -rf "$tmpd"; return 1; }
  if [ "$count" -eq 0 ]; then
    rm -rf "$tmpd"
    printf '   health floor: no touched file survives at %s — nothing for the floor to judge\n' "$HEAD_REF"
    return 0
  fi
  health_floor_split "$tmpd" || { rm -rf "$tmpd"; return 1; }
  health_floor_batches "$tmpd" "$rw"
  rc=$?
  rm -rf "$tmpd"
  return "$rc"
}

step_ccn() {
  command -v python3 >/dev/null 2>&1 || return 3
  local out="$LOG.ccn" rc
  python3 scanners/src/ccnscan.py . --fail > "$out" 2>&1
  rc=$?
  if [ "$rc" -eq 0 ]; then
    tail -n 1 "$out" | sed 's/^/   /'
  else
    sed 's/^/   /' "$out"
  fi
  return "$rc"
}

step_docscope() {
  command -v node >/dev/null 2>&1 || return 3
  node .github/scripts/docscopegate.mjs 2>&1 | sed 's/^/   /'
  return "${PIPESTATUS[0]}"
}

step_zanityledger() {
  command -v node >/dev/null 2>&1 || return 3
  local out="$LOG.zanityledger" rc
  node .github/scripts/zanityledger.mjs > "$out" 2>&1
  rc=$?
  sed 's/^/   /' "$out"
  [ "$rc" -eq 0 ] || return "$rc"
  node .github/scripts/gateverdict.mjs --is-skip "$out"
  case $? in
    0) return 4 ;;
    1) return 0 ;;
    *) return 1 ;;
  esac
}

step_agentsbudget() {
  command -v node >/dev/null 2>&1 || return 3
  node .github/scripts/agentsbudgetgate.mjs 2>&1 | sed 's/^/   /'
  return "${PIPESTATUS[0]}"
}

step_filelength() {
  command -v python3 >/dev/null 2>&1 || return 3
  local out="$LOG.filelength" rc
  python3 scanners/src/ccnscan.py . --files --fail > "$out" 2>&1
  rc=$?
  if [ "$rc" -eq 0 ]; then
    tail -n 1 "$out" | sed 's/^/   /'
  else
    sed 's/^/   /' "$out"
  fi
  return "$rc"
}

step_soft() {
  command -v python3 >/dev/null 2>&1 || return 0
  python3 scanners/src/ccnscan.py . --soft > "$SOFT_OUT" 2>&1
  return 0
}

step_depgraph() {
  command -v node >/dev/null 2>&1 || return 3
  [ -x node_modules/.bin/depcruise ] || return 3
  node .github/scripts/depgraph/depgraph.mjs
}

step_reachability() {
  command -v node >/dev/null 2>&1 || return 3
  local rw
  rw="$(find_repowise)" || return 3
  node .github/scripts/reachability-gate.mjs --base "$BASE" --repowise "$rw"
}

step_complexity() {
  local out="$LOG.complexity" rc
  npm run --silent complexity > "$out" 2>&1
  rc=$?
  grep -E '^(not ok|# (pass|fail))' "$out" | sed 's/^/   /'
  if [ "$rc" -ne 0 ] && grep -q 'INFRA ERROR (not an iteration)' "$out"; then
    grep -m1 'INFRA ERROR' "$out" | sed 's/^/   /'
    return 3
  fi
  return "$rc"
}

step_suite() {
  command -v node >/dev/null 2>&1 || return 3
  if ! find_suite_bash >/dev/null; then
    printf '   install bash 4.2+: brew install bash (macOS ships 3.2 at /bin/bash; the tracer needs BASH_XTRACEFD)\n'
    return 3
  fi
  local rc
  local args=(run --base "$BASE" --log "$LOG")
  [ "$ALL" -eq 1 ] && args+=(--all)
  [ "$STRICT" -eq 1 ] && args+=(--strict)
  node .github/scripts/domains.mjs "${args[@]}"
  rc=$?
  printf '   suite log: %s\n' "$LOG"
  return "$rc"
}
