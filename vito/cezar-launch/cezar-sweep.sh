SWEEP_CONTAINERS='^vito-(cezar|cezar-pub|proxy)-r[0-9]+$'
SWEEP_NETWORKS='^vito-net-r[0-9]+$'
NET_RETRIES="${CEZAR_NET_RETRIES:-3}"
NET_RETRY_WAIT="${CEZAR_NET_RETRY_WAIT:-1}"

have_docker() {
  command -v docker >/dev/null 2>&1
}

sweep_containers() {
  have_docker || return 0
  local names
  names="$(docker ps -a --filter name='^vito-' --format '{{.Names}}' 2>/dev/null | grep -E "$SWEEP_CONTAINERS")" || names=""
  [ -z "$names" ] || printf '%s\n' "$names"
}

sweep_running() {
  have_docker || return 0
  local names
  names="$(docker ps --filter name='^vito-' --format '{{.Names}}' 2>/dev/null | grep -E "$SWEEP_CONTAINERS")" || names=""
  [ -z "$names" ] || printf '%s\n' "$names"
}

sweep_networks() {
  have_docker || return 0
  local names
  names="$(docker network ls --filter name='^vito-net-' --format '{{.Name}}' 2>/dev/null | grep -E "$SWEEP_NETWORKS")" || names=""
  [ -z "$names" ] || printf '%s\n' "$names"
}

leftovers() {
  sweep_containers | sed 's/^/container /'
  sweep_networks | sed 's/^/network /'
}

sweep_plan() {
  sweep_containers | sed 's/^/would remove container /'
  sweep_networks | sed 's/^/would remove network /'
}

network_present() {
  sweep_networks | grep -qxF "$1"
}

disconnect_endpoints() {
  local net="$1" ep
  for ep in $(docker network inspect --format '{{range .Containers}}{{.Name}} {{end}}' "$net" 2>/dev/null); do
    docker network disconnect -f "$net" "$ep" >/dev/null 2>&1
  done
}

remove_network() {
  local net="$1" try=0
  while [ "$try" -lt "$NET_RETRIES" ]; do
    if docker network rm "$net" >/dev/null 2>&1 || ! network_present "$net"; then
      echo "removed network $net"
      SWEEP_REPAIRED=$((SWEEP_REPAIRED + 1))
      return 0
    fi
    try=$((try + 1))
    sleep "$NET_RETRY_WAIT"
  done
  disconnect_endpoints "$net"
  if docker network rm "$net" >/dev/null 2>&1 || ! network_present "$net"; then
    echo "removed network $net (after disconnect -f)"
    SWEEP_REPAIRED=$((SWEEP_REPAIRED + 1))
    return 0
  fi
  return 1
}

sweep_remove_containers() {
  local c
  for c in $(sweep_containers); do
    docker rm -f "$c" >/dev/null 2>&1
    if sweep_containers | grep -qxF "$c"; then
      echo "cezar sweep could not remove container $c" >&2
      SWEEP_FAILED=1
    else
      echo "removed container $c"
      SWEEP_REPAIRED=$((SWEEP_REPAIRED + 1))
    fi
  done
}

sweep_run() {
  SWEEP_FAILED=0
  SWEEP_REPAIRED=0
  have_docker || return 0
  sweep_remove_containers
  local n
  for n in $(sweep_networks); do
    remove_network "$n" || { echo "cezar sweep could not remove network $n" >&2; SWEEP_FAILED=1; }
  done
  [ "$SWEEP_REPAIRED" = 0 ] || echo "repaired $SWEEP_REPAIRED leftover(s)"
  [ "$SWEEP_FAILED" = 0 ] || echo "could not repair; see the lines above" >&2
  [ "$SWEEP_FAILED" = 0 ]
}
