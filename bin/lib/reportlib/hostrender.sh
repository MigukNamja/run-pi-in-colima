report_host_render_stamp() {
  local file="$1" want="$2" got=""
  [ -n "$want" ] || { printf 'unknown\n'; return 0; }
  [ -r "$file" ] || { printf 'unknown\n'; return 0; }
  got="$(sed -nE 's/^# ADR-0010 render stamp: tpl [^ ]+ sha256:([0-9a-f]{64}).*/\1/p' "$file" | head -n 1)"
  if [ -z "$got" ]; then
    printf 'unknown\n'
  elif [ "$got" = "$want" ]; then
    printf 'ok\n'
  else
    printf 'stale\n'
  fi
  return 0
}

report_host_render_notes() {
  local pim="$ROOT/bin/lib/pimirror.sh" host="$ROOT/.sandcastle" df want
  [ -f "$pim" ] && . "$pim"
  for df in Dockerfile Dockerfile.afk; do
    if [ "$df" = Dockerfile ]; then
      want="${PIMIRROR_TPL_SHA_DOCKERFILE:-}"
    else
      want="${PIMIRROR_TPL_SHA_DOCKERFILE_AFK:-}"
    fi
    case "$(report_host_render_stamp "$host/$df" "$want")" in
      ok) ;;
      *) report_note 'host render' ".sandcastle/$df host render stale — ./bin/init-repo.sh . --skip-build" ;;
    esac
  done
  return 0
}
