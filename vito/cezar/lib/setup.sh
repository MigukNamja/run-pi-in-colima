npm_cache_env() {
  local home="${HOME:-/nonexistent}"
  [ -n "${npm_config_cache:-}" ] && return 0
  mkdir -p "$home/.npm" 2>/dev/null && [ -w "$home/.npm" ] && return 0
  mkdir -p "${TMPDIR:-/tmp}/cezar-npm-cache" && export npm_config_cache="${TMPDIR:-/tmp}/cezar-npm-cache"
}

install_libs() {
  local -a cmd
  local want have out rc=0
  cmd=(bash "$VITO_ROOT/bin/lib/safeinstall.sh" host ci --no-audit --no-fund)
  want="$(sha256_of "$TARGET/package-lock.json")"
  have="$(cat "$TARGET/node_modules/.cezar-install-stamp" 2>/dev/null || true)"
  if [ -f "$TARGET/node_modules/.package-lock.json" ] && [ "$want" = "$have" ]; then
    return 0
  fi
  npm_cache_env
  out="$(cd "$TARGET" && "${cmd[@]}" 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ]; then
    printf '%s\n' "install: the library install failed, exit $rc: ${cmd[*]}" >&2
    printf '%s\n' "$out" | tail -n 40 >&2
    printf '%s\n' "install: fix: cd $TARGET && ${cmd[*]}" >&2
    return 1
  fi
  printf '%s\n' "$want" > "$TARGET/node_modules/.cezar-install-stamp"
}

lifecycle_config() {
  printf '%s\n' "$TARGET/.ai/cezar/config.json"
}

lifecycle_command() {
  printf 'bash %q' "$TARGET/bin/lib/worktreeprovision.sh"
}

lifecycle_registered() {
  [ -f "$(lifecycle_config)" ] && node -e '
const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
const e=((c.worktreeLifecycle||{}).afterCreate||[]).find((x)=>x.name==="provision-node-modules");
process.exit(e&&e.command===process.argv[2]?0:1)' "$(lifecycle_config)" "$(lifecycle_command)"
}

install_lifecycle() {
  lifecycle_registered && return 0
  mkdir -p "$(dirname "$(lifecycle_config)")"
  node -e '
const fs=require("fs");const f=process.argv[1];
let c={};try{c=JSON.parse(fs.readFileSync(f,"utf8"))}catch{}
const w=c.worktreeLifecycle||{};
const rest=(w.afterCreate||[]).filter((x)=>x.name!=="provision-node-modules");
c.worktreeLifecycle={afterCreate:[...rest,{id:"6f1d6c1e-5a1b-4c64-9d0e-3f2b7a9c4e10",name:"provision-node-modules",command:process.argv[2],timeoutSeconds:600}],beforeRemove:w.beforeRemove||[]};
fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")' "$(lifecycle_config)" "$(lifecycle_command)"
}

check_lifecycle() {
  if lifecycle_registered; then
    rep ok lifecycle "afterCreate provision-node-modules is registered in .ai/cezar/config.json"
  else
    rep missing lifecycle "afterCreate provision-node-modules is not registered (fix: bash vito/cezar/install.sh <target>)"
  fi
}

workflow_dest() {
  printf '%s\n' "$TARGET/.ai/cezar/workflows/afk-ticket.yaml"
}

install_workflow() {
  mkdir -p "$(dirname "$(workflow_dest)")"
  cmp -s "$HERE/afk-ticket.yaml" "$(workflow_dest)" || cp "$HERE/afk-ticket.yaml" "$(workflow_dest)"
}

check_workflow() {
  if cmp -s "$HERE/afk-ticket.yaml" "$(workflow_dest)"; then
    rep ok workflow ".ai/cezar/workflows/afk-ticket.yaml"
  else
    rep missing workflow ".ai/cezar/workflows/afk-ticket.yaml absent or differs from vito/cezar/afk-ticket.yaml"
  fi
}
