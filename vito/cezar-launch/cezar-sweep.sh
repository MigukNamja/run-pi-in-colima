SWEEP_CONTAINERS='^vito-(cezar|cezar-pub|proxy)-r[0-9]+$'
SWEEP_NETWORKS='^vito-net-r[0-9]+$'
NET_RETRIES="${CEZAR_NET_RETRIES:-3}"
NET_RETRY_WAIT="${CEZAR_NET_RETRY_WAIT:-1}"
OWNER_FILES='^(owner\.lock|owner-(record|next|publication)-[0-9a-f-]{36}\.(json|tmp))$'
LEASE_HOST='^[0-9a-f]{12}$'
WORK_DIRNAME='cezar-work'
CLONE_SUBDIR='clone'
DATA_LOCK_SUBDIR='.ai/cezar/server-lock'

have_docker() {
  command -v docker >/dev/null 2>&1
}

docker_answers() {
  have_docker && docker ps >/dev/null 2>&1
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

clone_lock_dir() {
  local repo="${1:-$ROOT}"
  printf '%s\n' "$HOME/$WORK_DIRNAME/${repo##*/}/$CLONE_SUBDIR/$DATA_LOCK_SUBDIR"
}

remove_owner_files() {
  local dir="$1" f
  [ -d "$dir" ] || return 0
  for f in "$dir"/*; do
    [ -f "$f" ] || continue
    printf '%s\n' "${f##*/}" | grep -Eq "$OWNER_FILES" || continue
    rm -f "$f" || { echo "cezar sweep could not remove lock $f" >&2; return 1; }
    echo "removed lock $f"
  done
  return 0
}

sweep_locks() {
  local dir host ids rc=0
  remove_owner_files "$(clone_lock_dir)" || rc=1
  if [ -n "$LEASE_DIR" ] && [ -d "$LEASE_DIR" ]; then
    ids="$(running_ids)"
    while read -r dir host; do
      [ -n "$dir" ] || continue
      printf '%s' "$host" | grep -Eq "$LEASE_HOST" || continue
      printf '%s\n' "$ids" | grep -q "^$host" && continue
      remove_owner_files "$dir" || rc=1
    done < <(lease_hosts)
  fi
  return "$rc"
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

sweep_stop() {
  sweep_run
  local rc=$? held
  LOCKS_LEFT=0
  held="$(sweep_running | head -n 1)"
  if [ -n "$held" ]; then
    echo "cezar sweep left the locks in place: container $held is still running" >&2
    LOCKS_LEFT=1
  elif ! docker_answers; then
    echo "cezar sweep left the locks in place: docker could not be asked what is running" >&2
    LOCKS_LEFT=1
  else
    sweep_locks || rc=1
  fi
  return "$rc"
}
