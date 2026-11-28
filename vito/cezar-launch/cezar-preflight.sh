TREE="${VITO_CEZAR_TREE:-$ROOT/.scratch/cezar}"
SELF="bash vito/cezar-launch/cezar.sh"

port_answers() {
  ( : >"/dev/tcp/127.0.0.1/$PORT" ) 2>/dev/null
}

keyring_name() {
  local platform arch suffix=""
  read -r platform arch < <(node -p 'process.platform + " " + process.arch' 2>/dev/null) || return 1
  case "$platform" in
    darwin) ;;
    linux) suffix="-gnu" ;;
    *) return 1 ;;
  esac
  printf '@napi-rs/keyring-%s-%s%s\n' "$platform" "$arch" "$suffix"
}

lease_hosts() {
  local f
  for f in "$LEASE_DIR"/*/owner.lock; do
    [ -f "$f" ] || continue
    printf '%s %s\n' "$(dirname "$f")" "$(sed -n 's/.*"host" *: *"\([^"]*\)".*/\1/p' "$f" | head -n 1)"
  done
}

running_ids() {
  docker ps --no-trunc --format '{{.ID}}' 2>/dev/null
}

lease_state() {
  local dir host ids
  ids="$(running_ids)"
  while read -r dir host; do
    [ -n "$dir" ] || continue
    if printf '%s' "$host" | grep -Eq '^[0-9a-f]{12}$'; then
      if printf '%s\n' "$ids" | grep -q "^$host"; then echo "held $dir"; else echo "stale $dir"; fi
    else
      echo "held $dir"
    fi
  done < <(lease_hosts)
}

check_docker() {
  command -v docker >/dev/null 2>&1 || { echo "docker CLI not on PATH; fix: install Docker or Colima, then colima start"; return 1; }
  docker info >/dev/null 2>&1 && return 0
  echo "docker daemon not reachable; fix: colima start"
  return 1
}

check_keyring() {
  local name
  name="$(keyring_name)" || { echo "no keyring package is known for this OS; fix: run start on macOS or Linux"; return 1; }
  [ -f "$TREE/node_modules/$name/package.json" ] && return 0
  echo "fork tree $TREE has no $name (installed on another OS); fix: cd $TREE && bash $ROOT/bin/lib/safeinstall.sh host ci"
  return 1
}

check_tree() {
  local porcelain
  [ -d "$TREE" ] || { echo "fork tree $TREE is missing; fix: gh repo clone MigukNamja/cezar-fork $TREE -- -b vito"; return 1; }
  porcelain="$(git -C "$TREE" status --porcelain 2>&1)" || { echo "cannot read fork tree $TREE: $porcelain; fix: git -C $TREE status"; return 1; }
  [ -z "$porcelain" ] && return 0
  echo "fork tree $TREE is dirty; fix: git -C $TREE stash push -m cezar-start"
  return 1
}

check_port() {
  port_answers || return 0
  echo "port $PORT is already answering; fix: $SELF stop, or free the port"
  return 1
}

check_lease() {
  local held
  held="$(lease_state | grep '^held ' | head -n 1)"
  [ -z "$held" ] && return 0
  echo "cockpit lease ${held#held } is held; fix: $SELF stop, or rm -rf ${held#held } once you have checked"
  return 1
}

preflight_failure() {
  local check msg
  for check in check_docker check_keyring check_tree check_port check_lease; do
    msg="$($check)" && continue
    printf '%s\n' "$msg" | tail -n 1
    return 1
  done
}
