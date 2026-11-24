#!/bin/sh
out=/sess/handback.bundle
models=/opt/vito/models.json

if [ -f "$models" ]; then
  mkdir -p "$HOME/.pi/agent" && cp "$models" "$HOME/.pi/agent/models.json"
fi

bundle() {
  git -C /work bundle create "$out.tmp" --all >/dev/null 2>&1 && mv -f "$out.tmp" "$out"
  rm -f "$out.tmp"
}

pid=
term=
trap 'term=1; [ -n "$pid" ] && kill -TERM "$pid" 2>/dev/null' TERM INT
exec 3<&0
if [ -z "$term" ]; then
  pi "$@" <&3 &
  pid=$!
  [ -n "$term" ] && kill -TERM "$pid" 2>/dev/null
fi
status=143
if [ -n "$pid" ]; then
  wait "$pid"
  status=$?
  wait "$pid" 2>/dev/null
fi
bundle
exit "$status"
