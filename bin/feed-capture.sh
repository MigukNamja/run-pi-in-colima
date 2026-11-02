#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

case "${1:-}" in
  "") ;;
  -h|--help|help)
    cat <<'USAGE'
feed-capture — one-command capture of the chief proxy's universe feed
(census + pi-session tails): the fleet-visibility artifact of the
Always-on Chief map's done condition.

Run on the host with the chief UP:

  bash bin/feed-capture.sh

Reads the per-start proxy port + token from .sandcastle/chief/, dials
127.0.0.1, performs the broker.hello + chief.feed handshake, and prints
the paste-back lines. Read-only: the feed builds its census host-side via
'herdr agent list' and tails the read-only session mounts.
USAGE
    exit 0 ;;
  *) echo "unknown argument '$1' — run with no arguments" >&2; exit 2 ;;
esac

st="$(bin/chief.sh status 2>&1 | sed -n '1p' || true)"
case "$st" in
  *"chief status: UP "*) ;;
  *) echo "chief is not UP — 'bin/chief.sh start' first. status said: ${st:-<no output>}" >&2; exit 1 ;;
esac

for f in .sandcastle/chief/proxy.port .sandcastle/chief/proxy.token; do
  [ -f "$f" ] || { echo "missing $f — the proxy mints it at start and reaps it at stop; 'bin/chief.sh restart' re-mints" >&2; exit 1; }
done

exec node bin/lib/feed-capture.mjs
