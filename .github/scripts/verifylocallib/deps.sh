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
    sleep "$secs" &
    local sleeper=$!
    trap 'kill "$sleeper" 2>/dev/null; exit 0' TERM
    wait "$sleeper"
    trap - TERM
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
  local HERE="$VL_DIR"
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
