#!/usr/bin/env bash
set -euo pipefail
set -m
cd "$(dirname "$0")/.."

settle_timeout="${MUX_CAPTURE_SETTLE_TIMEOUT_S:-240}"
reply_timeout="${MUX_CAPTURE_REPLY_TIMEOUT_S:-30}"
midstream_delay="${MUX_CAPTURE_MIDSTREAM_DELAY_S:-3}"
growth_timeout="${MUX_CAPTURE_GROWTH_TIMEOUT_S:-30}"

case "${1:-}" in
  "") ;;
  -h|--help|help)
    cat <<'USAGE'
mux-capture — one-command live capture of A1.6 #6: two-client mux + Ctrl-C client-death.

Run on the host with the chief UP (bin/chief.sh start):

  bash bin/mux-capture.sh

Opens two rpc clients (B the listener, A the prompter), drives the #310
frame sequence, SIGINTs A mid-stream, and prints the paste-back lines for
the #310 evidence comment. Knobs (seconds): MUX_CAPTURE_SETTLE_TIMEOUT_S,
MUX_CAPTURE_REPLY_TIMEOUT_S, MUX_CAPTURE_MIDSTREAM_DELAY_S,
MUX_CAPTURE_GROWTH_TIMEOUT_S.
USAGE
    exit 0 ;;
  *) echo "unknown argument '$1' — run with no arguments" >&2; exit 2 ;;
esac

st="$(bin/chief.sh status 2>&1 | sed -n '1p' || true)"
case "$st" in
  *"chief status: UP "*) ;;
  *) echo "chief is not UP — 'bin/chief.sh start' first. status said: ${st:-<no output>}" >&2; exit 1 ;;
esac

d="$(mktemp -d "${TMPDIR:-/tmp}/mux-capture.XXXXXX")"
bpid=
apid=
cleanup() {
  [ -n "$bpid" ] && kill -TERM -- -"$bpid" 2>/dev/null || true
  [ -n "$apid" ] && kill -TERM -- -"$apid" 2>/dev/null || true
  exec 8>&- 9>&- 2>/dev/null || true
  rm -rf "$d"
}
trap cleanup EXIT

mkfifo "$d/b.in" "$d/a.in"
bin/chief.sh rpc <"$d/b.in" >"$d/b.out" & bpid=$!
bin/chief.sh rpc <"$d/a.in" >"$d/a.out" & apid=$!
exec 8>"$d/b.in" 9>"$d/a.in"

printf '%s\n' '{"id":"c1","type":"prompt","message":"Reply with exactly: mux-ok"}' >&9

n=0
while [ "$n" -lt "$settle_timeout" ]; do
  grep -q agent_settled "$d/b.out" 2>/dev/null && break
  n=$((n + 1))
  sleep 1
done
grep -q agent_settled "$d/b.out" || {
  echo "capture failed: no agent_settled on B within ${settle_timeout}s — is the chief idle and healthy? (bin/chief.sh logs)" >&2
  exit 1
}

printf '%s\n' '{"id":"c2","type":"get_last_assistant_text"}' >&8

n=0
while [ "$n" -lt "$reply_timeout" ]; do
  grep -q '"id":"c2"' "$d/b.out" 2>/dev/null && break
  n=$((n + 1))
  sleep 1
done
grep -q '"id":"c2"' "$d/b.out" || {
  echo "capture failed: no c2 response within ${reply_timeout}s" >&2
  exit 1
}

echo "--- paste-back 1: two-client mux (B heard c1, B fetched the reply) ---"
grep '"id":"c2"' "$d/b.out" | tail -1

size_before="$(wc -c <"$d/b.out" | tr -d ' ')"
printf '%s\n' '{"id":"c3","type":"prompt","message":"Count slowly from 1 to 30, one number per line"}' >&9
sleep "$midstream_delay"
kill -INT -- -"$apid" 2>/dev/null || true
wait "$apid" 2>/dev/null || true

n=0
grew=no
while [ "$n" -lt "$growth_timeout" ]; do
  [ "$(wc -c <"$d/b.out" | tr -d ' ')" -gt "$size_before" ] && { grew=yes; break; }
  n=$((n + 1))
  sleep 1
done

echo "--- paste-back 2: client-death (A SIGINTed mid-stream) ---"
echo "B kept streaming after A's SIGINT: $grew"
bin/chief.sh status 2>&1 | sed -n '1p' || true
[ "$grew" = yes ]
