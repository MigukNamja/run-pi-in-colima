tsname_arg_model() {
  if [[ " $1 " != *" model "* ]]; then ARGS+=("$2"); return; fi
  case "$2" in
    --model=*) AFK_MODEL="${2#--model=}" ;;
    --model) AFK_MODEL="${3:-}"; ARG_CONSUMED=$(( $# >= 3 ? 2 : 1 )) ;;
    *) ARGS+=("$2") ;;
  esac
}

tsname_model_verify() {
  [[ " $1 " == *" model "* ]] || return 0
  AFK_MODEL="${AFK_MODEL-anthropic/claude-sonnet-5-5:medium}"
  [[ "$AFK_MODEL" =~ ^[^/:[:space:]]+/[^:[:space:]]+:(off|minimal|low|medium|high|xhigh|max)$ ]] || "$2" "$3"
  export AFK_MODEL
}
