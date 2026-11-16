
AFKRENDER_PAIR_MAIN=".sandcastle/main.mts"
AFKRENDER_PAIR_TUI=".sandcastle/tui.mts"
AFKRENDER_SC_CLI_REL="node_modules/@ai-hero/sandcastle/dist/main.js"
AFKRENDER_SC_PKG_REL="node_modules/@ai-hero/sandcastle/package.json"

afkrender_dirt_is_pair() {
  local line path seen=0
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    [[ "${line:0:3}" == " M " ]] || return 1
    path="${line:3}"
    case "$path" in
      "$AFKRENDER_PAIR_MAIN"|"$AFKRENDER_PAIR_TUI") seen=1 ;;
      *) return 1 ;;
    esac
  done < <(git status --porcelain --untracked-files=no 2>/dev/null)
  [[ "$seen" -eq 1 ]]
}

afkrender_head_has_renderer() {
  local f
  for f in bin/lib/afkslice.sh bin/lib/tuirender.sh bin/lib/providerkeys.sh bin/lib/parameterize.awk; do
    git cat-file -e "HEAD:$f" 2>/dev/null || return 1
  done
  return 0
}

afkrender_pinned_cli() {
  local root="$1" want have
  [[ -f "$root/$AFKRENDER_SC_CLI_REL" && -f "$root/$AFKRENDER_SC_PKG_REL" ]] || return 1
  want="$(git show HEAD:package-lock.json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).packages["node_modules/@ai-hero/sandcastle"].version)}catch{process.exit(1)}})')" || return 1
  have="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version)' "$root/$AFKRENDER_SC_PKG_REL")" || return 1
  [[ -n "$want" && "$want" == "$have" ]]
}

afkrender_head_inputs() {
  local main agent
  main="$(git show "HEAD:$AFKRENDER_PAIR_MAIN" 2>/dev/null)" || return 1
  agent="$(printf '%s\n' "$main" | sed -nE 's/^const AFK_AGENT = pi\((process\.env\.AFK_MODEL \|\| )?"([^"]+)"\);$/\2/p' | head -1)"
  AFKRENDER_IMAGE_AFK="$(printf '%s\n' "$main" | sed -nE 's/.*imageName: "([^"]+)".*/\1/p' | head -1)"
  [[ "$agent" == *:* && -n "$AFKRENDER_IMAGE_AFK" && "$AFKRENDER_IMAGE_AFK" == *-afk ]] || return 1
  AFKRENDER_MODEL_REF="${agent%:*}"
  AFKRENDER_THINKING="${agent##*:}"
  AFKRENDER_IMAGE="${AFKRENDER_IMAGE_AFK%-afk}"
  return 0
}

afkrender_stock_init() {
  local tmp="$1" root="$2" stub
  stub="$tmp/stub"
  mkdir -p "$stub" "$tmp/init" || return 1
  for name in docker gh; do printf '#!/bin/sh\nexit 1\n' > "$stub/$name"; chmod 0755 "$stub/$name"; done
  ( cd "$tmp/init" && PATH="$stub:$PATH" node "$root/$AFKRENDER_SC_CLI_REL" init \
      --agent pi --sandbox docker --template blank --issue-tracker github-issues --model glm-5.3-flash \
      --create-label true --build-image false --install-template-deps false ) >/dev/null 2>&1 || return 1
  [[ -f "$tmp/init/.sandcastle/main.mts" ]]
}

afkrender_stubs() {
  die() { printf '%s\n' "$*" >&2; exit 9; }
  info() { :; }
  warn() { :; }
}

afkrender_derive_keys() {
  source "$1/bin/lib/providerkeys.sh" || return 1
  pk_parse "$2" || return 1
  [[ -z "$PK_REFUSAL_TEXT" ]]
}

afkrender_pair_render() {
  local tmp="$1" head="$2"
  source "$head/bin/lib/afkslice.sh" || return 1
  source "$head/bin/lib/tuirender.sh" || return 1
  AFK_TMP="$tmp/init"
  afkslice_parameterize_main "$tmp/init/.sandcastle" "$tmp/init" || return 1
  afkslice_wire_main "$tmp/init" || return 1
  render_tui_entry || return 1
  cp .sandcastle/main.mts "$tmp/out/main.mts" && cp .sandcastle/tui.mts "$tmp/out/tui.mts"
}

afkrender_regenerate() {
  local tmp="$1" models="$2" head="$1/head"
  mkdir -p "$head" "$tmp/repo" "$tmp/out" || return 1
  git archive HEAD bin tui-run/src comment-gate 2>/dev/null | tar -x -C "$head" || return 1
  (
    cd "$tmp/repo" && git init -q . && mkdir -p .sandcastle || exit 1
    afkrender_stubs
    SCRIPT_DIR="$head/bin"; MODEL="glm-5.3-flash"
    MODEL_REF="$AFKRENDER_MODEL_REF"; THINKING="$AFKRENDER_THINKING"
    IMAGE="$AFKRENDER_IMAGE"; IMAGE_AFK="$AFKRENDER_IMAGE_AFK"
    afkrender_derive_keys "$head" "$models" && afkrender_pair_render "$tmp" "$head"
  ) >/dev/null 2>&1
}

afkrender_ready() {
  local root="$1" models="$2"
  afkrender_dirt_is_pair || return 1
  afkrender_head_has_renderer || return 1
  [[ -f "$models" ]] || return 1
  afkrender_pinned_cli "$root" || return 1
  afkrender_head_inputs
}

afkrender_matches() {
  local tmp="$1" root="$2" models="$3"
  afkrender_stock_init "$tmp" "$root" || return 1
  afkrender_regenerate "$tmp" "$models" || return 1
  cmp -s "$tmp/out/main.mts" "$root/$AFKRENDER_PAIR_MAIN" || return 1
  cmp -s "$tmp/out/tui.mts" "$root/$AFKRENDER_PAIR_TUI"
}

afkrender_is_own_render() {
  local root tmp models="$HOME/.pi/agent/models.json" rc=1
  root="$(git rev-parse --show-toplevel 2>/dev/null)" || return 1
  afkrender_ready "$root" "$models" || return 1
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/afkrender.XXXXXX")" || return 1
  if afkrender_matches "$tmp" "$root" "$models"; then rc=0; fi
  rm -rf "$tmp"
  return "$rc"
}
