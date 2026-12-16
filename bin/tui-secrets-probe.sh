#!/usr/bin/env bash
set -uo pipefail

usage() { echo "usage: bin/tui-secrets-probe.sh <tui-container> <egress-log-path>" >&2; exit 2; }
[ "$#" -eq 2 ] || usage
CONTAINER="$1"
EGRESS_LOG="$2"
FAILED=0

pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; FAILED=1; }

SCAN='
proc="$1"; root="$2"; procs=0; banned="GH_TOKEN|GH_ENTERPRISE_TOKEN|OBSIDIAN_API_KEY|TAILSCALE_AUTHKEY"
for p in "$proc"/[0-9]*; do [ -d "$p" ] && procs=$((procs + 1))
  for f in environ cmdline; do
    [ -r "$p/$f" ] && tr "\0" "\n" < "$p/$f" | grep -qE "(^|[^A-Za-z_])($banned)=" && echo "leak $f ${p##*/}"
  done
  [ -r "$p/environ" ] && tr "\0" "\n" < "$p/environ" | grep -q "^HERDR_BROKER_TOKEN=." && echo "broker-present"
done
grep -rIlE "(^|[^A-Za-z_])($banned)=." "$root" --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev --exclude-dir=node_modules 2>/dev/null | sed "s/^/leak file /"
echo "scan-done procs=$procs files=$(find "$root" \( -name proc -o -name sys -o -name dev -o -name node_modules \) -prune -o -type f -print 2>/dev/null | wc -l)"
'

if ! command -v docker >/dev/null 2>&1; then fail "docker is not on PATH — the credential scan did not run"; scan_out=""
elif ! scan_out="$(printf '%s\n' "$SCAN" | docker exec -i "$CONTAINER" bash -s -- "${PROBE_PROC:-/proc}" "${PROBE_ROOT:-/}" 2>&1)" || ! printf '%s\n' "$scan_out" | grep -q '^scan-done '; then fail "the credential scan produced no completion sentinel: $(printf '%s' "$scan_out" | head -n 1)"
elif leaks="$(printf '%s\n' "$scan_out" | awk '/^leak /')" && [ -n "$leaks" ]; then fail "banned credential names found:"; printf '%s\n' "$leaks"
else pass "no GH_TOKEN, GH_ENTERPRISE_TOKEN, OBSIDIAN_API_KEY or TAILSCALE_AUTHKEY in any environment, command line or file"; fi
if printf '%s\n' "$scan_out" | grep -q '^broker-present$'; then pass "HERDR_BROKER_TOKEN is present"; else fail "HERDR_BROKER_TOKEN is absent from every process"; fi

http_line() {
  docker exec "$CONTAINER" bash -c "exec 3<>/dev/tcp/$1/$2 && printf 'GET / HTTP/1.0\r\n\r\n' >&3 && head -n 1 <&3" 2>/dev/null
}
tcp_open() {
  docker exec "$CONTAINER" bash -c "exec 3<>/dev/tcp/$1/$2" >/dev/null 2>&1
}

if http_line obsidianproxy 27123 | grep -q '^HTTP/'; then pass "Obsidian answers through the TUI sidecar (obsidianproxy:27123)"; else fail "no HTTP answer from obsidianproxy:27123"; fi
if tcp_open ghrwproxy 8443; then pass "GitHub reaches the read-write sidecar (ghrwproxy:8443)"; else fail "ghrwproxy:8443 is unreachable"; fi

networks_of() { docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$1" | tr ' ' '\n' | grep -v '^$' | grep -v '^bridge$' | sort | tr '\n' ' '; }
tui_nets="$(networks_of "$CONTAINER")"
afk_reach=""
sidecars=0
for label in runpi.ghrw runpi.obsidian; do
  for sidecar in $(docker ps --filter "label=$label" --format '{{.Names}}'); do
    sidecars=$((sidecars + 1))
    for n in $(networks_of "$sidecar"); do
      case " $tui_nets " in *" $n "*) ;; *) afk_reach="$afk_reach $sidecar@$n" ;; esac
    done
  done
done
if [ "$sidecars" -eq 0 ]; then fail "no GitHub or Obsidian sidecar container is running"
elif [ -z "$afk_reach" ]; then pass "the GitHub and Obsidian sidecars sit only on the TUI's network — the AFK network cannot reach them"; else fail "sidecar on a network the TUI does not hold:$afk_reach"; fi

HOST="probe-$(date +%s)-$$.example.com"
docker exec "$CONTAINER" bash -c "exec 3<>/dev/tcp/egressproxy/3128 && printf 'CONNECT $HOST:443 HTTP/1.1\r\nHost: $HOST:443\r\n\r\n' >&3 && head -n 1 <&3" >/dev/null 2>&1
logged=""
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  if [ -r "$EGRESS_LOG" ] && grep -q "\"fqdn\":\"$HOST\"" "$EGRESS_LOG"; then logged=1; break; fi
  sleep 0.25
done
if [ -n "$logged" ]; then pass "a connection to $HOST appears in the egress log"; else fail "no egress log line for $HOST in $EGRESS_LOG"; fi

if [ "$FAILED" -eq 0 ]; then echo "TUI SECRETS PROBE: PASS"; else echo "TUI SECRETS PROBE: FAIL"; fi
exit "$FAILED"
