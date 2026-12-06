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

vm_probe() {
  perl -e '$p=fork; die "fork failed\n" unless defined $p; if(!$p){setpgrp(0,0); exec @ARGV or exit 127} $SIG{ALRM}=sub{kill "TERM",-$p; kill "KILL",-$p; exit 124}; $t=$ENV{CEZAR_VM_SIZE_TIMEOUT}; $t=10 unless defined $t && $t=~/^[1-9][0-9]*$/; alarm($t); waitpid($p,0); exit($?>>8)' "$@"
}

check_vm_size() {
  local expect_cpus="${CEZAR_EXPECT_CPUS:-6}" expect_gib="${CEZAR_EXPECT_MEMORY_GIB:-18}"
  local out cpus mem gib bad=""
  if ! out="$(vm_probe docker info --format '{{.NCPU}} {{.MemTotal}}' 2>/dev/null)" || ! read -r cpus mem <<<"$out"; then
    echo "vm-size: advisory: could not read the VM size from docker info; fix: colima start" >&2
    return 0
  fi
  case "$cpus" in "" | *[!0-9]*) bad=1 ;; esac
  case "$mem" in "" | *[!0-9]*) bad=1 ;; esac
  if [ -n "$bad" ]; then
    echo "vm-size: advisory: unreadable VM size from docker info; fix: colima start" >&2
    return 0
  fi
  gib=$((mem / 1073741824))
  [ "$cpus" -ge "$expect_cpus" ] && [ "$gib" -ge "$expect_gib" ] && return 0
  echo "vm-size: advisory: the VM has $cpus cpus and ${gib} GiB, expected $expect_cpus cpus and $expect_gib GiB; fix: colima stop && colima start --cpu $expect_cpus --memory $expect_gib (add -p <profile> for a non-default profile; adjust with CEZAR_EXPECT_CPUS / CEZAR_EXPECT_MEMORY_GIB)" >&2
  return 0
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

tailnet_enabled() {
  [ "${CEZAR_TAILNET:-0}" = 1 ]
}

tailscale_dnsname() {
  tailscale status --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d));process.stdin.on("end",()=>{let j;try{j=JSON.parse(s)}catch{process.exit(1)};const d=j.Self&&j.Self.DNSName;if(j.BackendState!=="Running"||!d)process.exit(1);process.stdout.write(String(d).replace(/\.$/,""))})'
}

tailnet_container() {
  local c="$1" env
  [ -n "$c" ] || return 1
  env="$(docker inspect "$c" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null)" || return 1
  printf '%s\n' "$env" | grep -qx 'CEZ_REMOTE=1'
}

serve_rule_present() {
  node -e 'let s="";process.stdin.on("data",(d)=>(s+=d));process.stdin.on("end",()=>{let j;try{j=JSON.parse(s)}catch{process.exit(1)};const w=(j&&j.Web)||{};const port=String(process.argv[1]).replace(/[.*+?^${}()|[\]\\]/g,"\\$&");const ok=Object.entries(w).some(([k,v])=>String(k).endsWith(":8443")&&v&&v.Handlers&&Object.values(v.Handlers).some((h)=>h&&new RegExp("127[.]0[.]0[.]1:"+port+"(?:/|$)").test(h.Proxy||"")));process.exit(ok?0:1)})' "$PORT"
}

check_tailscale() {
  tailnet_enabled || return 0
  if ! command -v tailscale >/dev/null 2>&1; then
    echo "CEZAR_TAILNET=1: cannot check Tailscale Serve, no tailscale binary on PATH; fix: install and sign in to Tailscale, then $SELF start"
    return 1
  fi
  if ! tailscale_dnsname >/dev/null; then
    echo "CEZAR_TAILNET=1: cannot check Tailscale Serve, Tailscale is not signed in or not running; fix: open Tailscale and sign in, then $SELF start"
    return 1
  fi
  local serve
  if ! serve="$(tailscale serve status --json 2>/dev/null)"; then
    echo "CEZAR_TAILNET=1: cannot read tailscale serve status; fix: tailscale serve --bg --https=8443 $PORT"
    return 1
  fi
  if ! printf '%s' "$serve" | serve_rule_present; then
    echo "CEZAR_TAILNET=1: no Tailscale Serve rule on 8443 to $PORT; fix: tailscale serve --bg --https=8443 $PORT"
    return 1
  fi
  return 0
}

tailnet_opened() {
  local dns
  if dns="$(tailscale_dnsname 2>/dev/null)"; then
    echo "tailnet on: open https://$dns:8443 from any tailnet device"
  else
    echo "tailnet on: cannot read the Tailscale DNS name; open http://127.0.0.1:$PORT on this Mac"
  fi
}

preflight_failure() {
  local check msg
  for check in check_docker check_keyring check_tree check_port check_lease check_tailscale; do
    msg="$($check)" && continue
    printf '%s\n' "$msg" | tail -n 1
    return 1
  done
  check_vm_size
  return 0
}
