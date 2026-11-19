step_comments() {
  node comment-gate/src/nocomments.mjs check --base "$BASE"
}

step_secrets() {
  local g
  g="$(find_gitleaks)" || return 3
  "$g" git --redact --log-opts "$BASE..HEAD" .
}

step_assertions() {
  command -v node >/dev/null 2>&1 || return 3
  node .github/scripts/assertions-gate.mjs --base "$BASE"
}

step_workflows() {
  local a
  a="$(find_actionlint)" || return 3
  "$a" -color=false
}

VERIFY_TOUCHED_CEILING=300

health_segment() {
  local rw="$1"
  "$rw" health check "$BASE...$HEAD_REF" --fail-on worsened --fail-at high || return
  health_floor "$rw"
}

health_range_files() {
  git diff --name-only "$1...$2" | wc -l | tr -d ' '
}

health_split() {
  local rw="$1" lo="$2" hi="$3" mid n
  n="$(health_range_files "$lo" "$hi")"
  mid="$(git rev-list --first-parent "$lo..$hi" | sed -n "$(( $(git rev-list --first-parent --count "$lo..$hi") / 2 + 1 ))p")"
  if [ "$n" -le "$VERIFY_TOUCHED_CEILING" ] || [ -z "$mid" ] || [ "$mid" = "$hi" ]; then
    BASE="$lo" HEAD_REF="$hi" health_segment "$rw"
    return
  fi
  health_split "$rw" "$lo" "$mid" || return
  health_split "$rw" "$mid" "$hi"
}

step_health() {
  local rw
  rw="$(find_repowise)" || return 3
  health_split "$rw" "$BASE" "$HEAD_REF"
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

health_floor() {
  local rw="$1" tmpd count rc
  tmpd="$(mktemp -d)" || { printf 'verify-local: health floor cannot create its temp dir: mktemp -d failed\n' >&2; return 1; }
  count="$(health_touched_list "$tmpd/list")" || { rm -rf "$tmpd"; return 1; }
  if [ "$count" -gt "$VERIFY_TOUCHED_CEILING" ]; then
    rm -rf "$tmpd"
    printf 'verify-local: health touched-file floor refused — the touched set is %d files, over the %d-file ceiling; the floor refuses here rather than handing repowise a range it errors on\n' "$count" "$VERIFY_TOUCHED_CEILING" >&2
    return 1
  fi
  if [ "$count" -eq 0 ]; then
    rm -rf "$tmpd"
    printf '   health floor: no touched file survives at %s — nothing for the floor to judge\n' "$HEAD_REF"
    return 0
  fi
  health_floor_commit "$tmpd" "$rw" "$count"
  rc=$?
  rm -rf "$tmpd"
  return "$rc"
}

step_ccn() {
  command -v python3 >/dev/null 2>&1 || return 3
  local out="$LOG.ccn" rc
  python3 bin/lib/ccnscan.py . --fail > "$out" 2>&1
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

step_filelength() {
  command -v python3 >/dev/null 2>&1 || return 3
  local out="$LOG.filelength" rc
  python3 bin/lib/ccnscan.py . --files --baseline .filelength-baseline.json --fail > "$out" 2>&1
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
  python3 bin/lib/ccnscan.py . --soft > "$SOFT_OUT" 2>&1
  return 0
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
