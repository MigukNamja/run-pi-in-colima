#!/usr/bin/env bash
set -uo pipefail

STEPS=(deps comments secrets assertions workflows health ccn filelength reachability complexity suite)
ONLY=()
LIST=0
STRICT=0
ALL=0
DEPS_HINT=""

usage() {
  cat <<'USAGE'
usage: bash .github/scripts/verify-local.sh [--only <step>]... [--list] [--strict] [--all]

Runs, locally, the checks the .github/workflows/ definitions carry. Exit 0 only when every
step that ran passed; a missing tool skips loudly with its install line.

steps:
  deps        test.yml + macos.yml — probe every requires[].path domains.json declares;
              run the absent ones' hints (npm ci per prefix), re-probe, and exit 3
              with `install <hint>` when a path is still missing
  comments    comment-gate.yml     — banned comments on the lines this branch adds
  secrets     secret-scan.yml      — gitleaks over the commits this branch adds
  assertions  pre-push (hook floor) — a test()/it() block this branch's diff touches
              whose body carries no assertion — direct, through a same-file
              helper that asserts, a vetted helper or an allowlist entry — is
              refused (#648)
  workflows   workflow-lint.yml    — actionlint over .github/workflows
  health      quality-gate.yml     — repowise ratchet, origin/main...HEAD
  ccn         test.yml             — the per-function census over the whole tree:
              every function at most CCN 10 and 50 lines, the over-count held
              to the shrink-only ratchet in .functionlength-baseline.json
              (ADR-0055)
  filelength  test.yml             — every judged file at most 150 code lines,
              JSON at 400; new files absolutely, baselined ones against the
              shrink-only ratchet in .filelength-baseline.json (ADR-0059)
  reachability (advisory)           — which complex touched functions no test
              reaches, and what the tool's claim rests on (measured / estimated
              pairing / unverified); findings never fail (#646)
  complexity  test.yml             — npm run complexity (the committed graph baseline)
  suite       test.yml + macos.yml — the domains this branch touches, plus the
              always-run cross-domain contract group (domains.json)

flags:
  --strict    a missing tool FAILS the step instead of skipping it — the
              pre-push gate runs this, so a push is never unverified
  --all       run every domain's suite, not only the touched ones — the whole
              tree in one run (a landing's final check, or a base ref you do
              not trust)

env:
  VERIFY_BASE   base ref to compare against (default origin/main)
  VERIFY_DEPS_TIMEOUT_SECS   each declared hint's deadline during the deps step
                (default 600s); a hint killed at the bound is a provisioning failure
  VERIFY_HEAD   head ref the health step judges (default HEAD) — the AFK boundary
                pins it to afk/staging over the merge-base, so only the branch's own
                changes are judged (ADR-0042)
  VERIFY_LOG    where the suite's TAP log lands (default a temp file)
  VERIFY_DOMAIN_TIMEOUT_SECS  each domain suite entry's deadline (default 180s);
                the deadline kills the domain's whole process group and records
                FAIL <name> — exceeded <n>s with the partial TAP it produced
  VERIFY_DOMAIN_DRAIN_SECS    how long an exited suite waits for close before
                proceeding without it (default 10s) — a descendant holding the
                pipes no longer holds the run
  REPOWISE_BIN  the repowise binary the health step runs — an executable value
                replaces the whole search (PATH and the pinned venv are not
                consulted); a set but missing value skips the step; unset means
                the default search: PATH, then ~/.local/repowise-venv/bin
  VERIFY_SUITE_BASH  a bash path to require for the suite's tracer — unset
                means probe BASHCOV_BASH, /opt/homebrew/bin/bash,
                /usr/local/bin/bash, then bash; the step refuses without 4.2+

This is not independent verification: it is the same commands the workflows define, on your
machine. The macOS job's purpose — catching GNU-vs-BSD divergence — is only
served by running it on a Mac.
USAGE
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --list) LIST=1 ;;
    --strict) STRICT=1 ;;
    --all) ALL=1 ;;
    --only)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then printf 'verify-local: --only needs a step name\n' >&2; exit 2; fi
      ONLY+=("$2")
      shift
      ;;
    --only=*)
      if [ -z "${1#--only=}" ]; then printf 'verify-local: --only needs a step name\n' >&2; exit 2; fi
      ONLY+=("${1#--only=}")
      ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'verify-local: unknown argument %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

want() {
  [ "${#ONLY[@]}" -eq 0 ] && return 0
  local s
  for s in "${ONLY[@]}"; do [ "$s" = "$1" ] && return 0; done
  return 1
}

for s in ${ONLY[@]+"${ONLY[@]}"}; do
  known=0
  for k in "${STEPS[@]}"; do [ "$s" = "$k" ] && known=1; done
  if [ "$known" -eq 0 ]; then
    printf 'verify-local: unknown step %s (known: %s)\n' "$s" "${STEPS[*]}" >&2
    exit 2
  fi
done

if [ "$LIST" -eq 1 ]; then
  printf '%s\n' "${STEPS[@]}"
  exit 0
fi

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || { printf 'verify-local: not inside a git worktree\n' >&2; exit 1; }
cd "$ROOT" || exit 1

BASE="${VERIFY_BASE:-origin/main}"
HEAD_REF="${VERIFY_HEAD:-HEAD}"
LOG="${VERIFY_LOG:-$(mktemp -t verify-local-XXXXXX.log)}"
mkdir -p "$(dirname "$LOG")"
FAILED=()
PASSED=()
SKIPPED=()

pass() { PASSED+=("$1"); printf '   PASS %s\n' "$1"; }
fail_run() { FAILED+=("$1"); printf '   FAIL %s\n' "$1"; }

deps_hint() {
  if [ -n "$DEPS_HINT" ]; then
    printf 'install %s\n' "$DEPS_HINT"
  else
    printf '%s\n' "install node (the deps step reads domains.json and runs the manifest's declared installs with it)"
  fi
}

hint_for() {
  case "$1" in
    deps) deps_hint ;;
    secrets) printf '%s\n' "install gitleaks: a checksummed release from https://github.com/gitleaks/gitleaks/releases (or brew install gitleaks)" ;;
    assertions) printf '%s\n' "install node (the assertion floor's runtime)" ;;
    workflows) printf '%s\n' "install actionlint: brew install actionlint (the workflow pins a checksummed release)" ;;
    health|reachability) printf '%s\n' "install repowise: uv tool install repowise==0.60.1 (ADR-0032 pins the version and carries the arm64 parser.h + CPATH recipe)" ;;
    ccn) printf '%s\n' "install python3 (the census is python3 and its standard library only)" ;;
    filelength) printf '%s\n' "install python3 (the file census is python3 and its standard library only)" ;;
    suite) printf '%s\n' "install node (the suite's runtime) and bash 4.2+: brew install bash (macOS ships 3.2 at /bin/bash; the tracer needs BASH_XTRACEFD); a domain's own toolchain is named on its SKIP line" ;;
    *) printf '%s\n' "the step's tool is missing" ;;
  esac
}

bash_at_least_42() {
  local v="$1" major minor
  major="${v%%.*}"
  minor="${v#*.}"
  case "$major" in ''|*[!0-9]*) return 1 ;; esac
  case "$minor" in ''|*[!0-9]*) minor=0 ;; esac
  [ "$major" -gt 4 ] || { [ "$major" -eq 4 ] && [ "$minor" -ge 2 ]; }
}

suite_bash_candidate() {
  local c="$1" v
  case "$c" in
    */*) [ -x "$c" ] || return 1 ;;
  esac
  v="$("$c" -c 'printf %s "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"' 2>/dev/null)" || return 1
  bash_at_least_42 "$v" || return 1
  printf '%s\n' "$c"
}

find_suite_bash() {
  local c
  if [ -n "${VERIFY_SUITE_BASH:-}" ]; then
    [ -x "$VERIFY_SUITE_BASH" ] || return 1
    suite_bash_candidate "$VERIFY_SUITE_BASH" || return 1
    return 0
  fi
  for c in "${BASHCOV_BASH:-}" /opt/homebrew/bin/bash /usr/local/bin/bash bash; do
    [ -n "$c" ] || continue
    suite_bash_candidate "$c" && return 0
  done
  return 1
}

find_gitleaks() {
  if command -v gitleaks >/dev/null 2>&1; then command -v gitleaks; return 0; fi
  if [ -x "$HOME/.local/bin/gitleaks" ]; then printf '%s\n' "$HOME/.local/bin/gitleaks"; return 0; fi
  return 1
}

find_actionlint() {
  if command -v actionlint >/dev/null 2>&1; then command -v actionlint; return 0; fi
  if [ -x "$HOME/.local/bin/actionlint" ]; then printf '%s\n' "$HOME/.local/bin/actionlint"; return 0; fi
  return 1
}

find_repowise() {
  if [ -n "${REPOWISE_BIN:-}" ]; then
    if [ -x "$REPOWISE_BIN" ]; then printf '%s\n' "$REPOWISE_BIN"; return 0; fi
    return 1
  fi
  if command -v repowise >/dev/null 2>&1; then command -v repowise; return 0; fi
  if [ -x "$HOME/.local/repowise-venv/bin/repowise" ]; then printf '%s\n' "$HOME/.local/repowise-venv/bin/repowise"; return 0; fi
  return 1
}

deps_entries() {
  node -e '
    const fs = require("fs");
    let manifest = {};
    try { manifest = JSON.parse(fs.readFileSync("domains.json", "utf8")); } catch { process.exit(0); }
    const seen = new Set();
    for (const domain of manifest.domains ?? []) {
      for (const need of domain.requires ?? []) {
        if (!need || typeof need.path !== "string" || !need.path || typeof need.hint !== "string" || !need.hint) continue;
        if (seen.has(need.hint)) continue;
        seen.add(need.hint);
        process.stdout.write(need.path + "\t" + need.hint + "\t" + (need.servedBy ?? "") + "\t" + (need.servedLockfile ?? "") + "\n");
      }
    }
  '
}

deps_timeout_secs() {
  local n="${VERIFY_DEPS_TIMEOUT_SECS:-600}"
  case "$n" in ''|*[!0-9]*) n=600 ;; esac
  [ "$n" -gt 0 ] || n=600
  printf '%s\n' "$n"
}

run_hint_bounded() {
  local hint="$1" secs="$2" log="$3" fired="$3.exceeded" pid watchdog rc
  rm -f "$fired"
  sh -c "$hint" >"$log" 2>&1 </dev/null &
  pid=$!
  (
    sleep "$secs"
    : > "$fired"
    kill -TERM "$pid" 2>/dev/null
    sleep 10
    kill -KILL "$pid" 2>/dev/null
  ) >/dev/null 2>&1 </dev/null &
  watchdog=$!
  wait "$pid"
  rc=$?
  kill "$watchdog" 2>/dev/null
  wait "$watchdog" 2>/dev/null
  if [ "$rc" -ne 0 ] && [ -e "$fired" ]; then rc=124; fi
  rm -f "$fired"
  return "$rc"
}

deny_note() {
  [ -n "${RPI_EGRESS_DENIED_NS:-}" ] || return 0
  printf '   note: the egress deny is active (%s) — provisioning cannot download inside the denied phase; run the install outside the denied phase, then re-run the gate\n' "$RPI_EGRESS_DENIED_NS"
}

deps_entry_run() {
  local path="$1" hint="$2" servedby="$3" lockfile="$4" secs="$5" here="$6" st sv cu log rc
  st=""; sv=""; cu=""
  if [ -n "$servedby" ] && [ -e "$servedby" ]; then
    read -r st sv cu <<<"$(node "$here/deps-satisfied.mjs" "$PWD" "$path" "$servedby" "$lockfile")"
    if [ "$st" = "served" ]; then
      printf '   deps  %s is served by %s (lockfile matches) — no provisioning\n' "$path" "$servedby"
      return 0
    fi
    if [ "$st" != "absent" ]; then
      printf '   FAIL deps — %s is served by %s but the baked tree is stale: baked lockfile %s, current %s — the served tree is rebuilt by the image, never provisioned into the shared tree; relaunch the launcher (bin/afk.sh) to rebuild the image once\n' \
        "$path" "$servedby" "${sv:-unknown}" "${cu:-unknown}"
      return 3
    fi
  fi
  printf '   provisioning %s — %s\n' "$path" "$hint"
  DEPS_HINT="$hint"
  log="$(mktemp -t verify-deps-XXXXXX.log)"
  run_hint_bounded "$hint" "$secs" "$log"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    if [ "$rc" -eq 124 ]; then
      printf '   provisioning %s — exceeded %ss — killed\n' "$path" "$secs"
    fi
    tail -n 20 "$log" | sed 's/^/     /'
    printf '   install %s\n' "$hint"
    deny_note
    rm -f "$log"
    return 3
  fi
  rm -f "$log"
  if [ ! -e "$path" ]; then
    printf '   install %s\n' "$hint"
    deny_note
    return 3
  fi
  return 0
}

step_deps() {
  command -v node >/dev/null 2>&1 || return 3
  local entries
  entries="$(deps_entries)" || return 3
  [ -n "$entries" ] || return 0
  local secs
  secs="$(deps_timeout_secs)"
  local HERE
  HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  local path hint servedby lockfile
  while IFS=$'\t' read -r path hint servedby lockfile; do
    [ -n "$path" ] || continue
    [ -e "$path" ] && continue
    deps_entry_run "$path" "$hint" "$servedby" "$lockfile" "$secs" "$HERE" || return 3
  done <<DEPS_ENTRIES
$entries
DEPS_ENTRIES
  return 0
}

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

step_health() {
  local rw
  rw="$(find_repowise)" || return 3
  "$rw" health check "$BASE...$HEAD_REF" --fail-on worsened --fail-at high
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

dispatch() {
  case "$1" in
    deps) step_deps ;;
    comments) step_comments ;;
    secrets) step_secrets ;;
    assertions) step_assertions ;;
    workflows) step_workflows ;;
    *) dispatch_shape "$1" ;;
  esac
}

dispatch_shape() {
  case "$1" in
    health) step_health ;;
    ccn) step_ccn ;;
    filelength) step_filelength ;;
    reachability) step_reachability ;;
    complexity) step_complexity ;;
    suite) step_suite ;;
  esac
}

for step in "${STEPS[@]}"; do
  want "$step" || continue
  printf '\n== %s\n' "$step"
  dispatch "$step"
  rc=$?
  if [ "$rc" -eq 3 ] && [ "$STRICT" -eq 1 ]; then
    FAILED+=("$step")
    printf '   FAIL %s — the step cannot run here: %s\n' "$step" "$(hint_for "$step")"
  elif [ "$rc" -eq 3 ]; then
    SKIPPED+=("$step")
    printf '   SKIP %s — %s\n' "$step" "$(hint_for "$step")"
  elif [ "$rc" -eq 0 ]; then
    pass "$step"
  else
    fail_run "$step"
  fi
done

printf '\n== summary\n'
printf '   %d passed, %d failed, %d skipped\n' "${#PASSED[@]}" "${#FAILED[@]}" "${#SKIPPED[@]}"
if [ "${#FAILED[@]}" -gt 0 ]; then
  printf '   failed: %s\n' "${FAILED[*]}"
  exit 1
fi
if [ "${#SKIPPED[@]}" -gt 0 ]; then
  printf '   skipped: %s (install the tool to cover them)\n' "${SKIPPED[*]}"
fi
printf '   local only — GitHub Actions is usage-blocked here, so this IS the executor (ADR-0033); the macOS divergences still need a Mac\n'
exit 0
