#!/bin/sh
out=/sess/handback.bundle

bundle() {
  git -C /work bundle create "$out.tmp" --all >/dev/null 2>&1 && mv -f "$out.tmp" "$out"
  rm -f "$out.tmp"
}

exec 3<&0
pi "$@" <&3 &
pid=$!
trap 'kill -TERM "$pid" 2>/dev/null' TERM INT
wait "$pid"
status=$?
wait "$pid" 2>/dev/null
bundle
exit "$status"
