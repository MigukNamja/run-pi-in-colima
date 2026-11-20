#!/usr/bin/env bash
deps=/opt/afk-deps
status=/home/agent/outbox/setup-status.txt
while [ $# -gt 0 ]; do
  case "$1" in
    --deps-dir) deps=${2:?deps dir}; shift 2 ;;
    *) status=$1; shift ;;
  esac
done
start=$(date +%s)
fail() {
  line="failed after $(($(date +%s) - start))s: $1"
  printf "%s" "$line" >"$status.tmp" && mv -f "$status.tmp" "$status"
  printf "ERROR: sandbox setup: %s\n  Remedy: rebuild the AFK image on the host: bin/afk.sh --rebuild\n" "$1" >&2
  exit 1
}
[ -f "$deps/lockfile-sha256" ] && [ -d "$deps/node_modules" ] || fail "no baked dependencies at $deps"
have=$(tr -d "[:space:]" <"$deps/lockfile-sha256")
want=$(sha256sum package-lock.json | cut -d" " -f1)
[ -n "$want" ] && [ "$have" = "$want" ] || fail "baked dependencies are for lockfile ${have:-none}, package-lock.json is ${want:-unreadable}"
if [ ! -e node_modules ]; then
  ln -s "$deps/node_modules" node_modules || fail "cannot link $deps/node_modules into the worktree"
fi
printf "%s" "ok in $(($(date +%s) - start))s" >"$status.tmp" && mv -f "$status.tmp" "$status"
