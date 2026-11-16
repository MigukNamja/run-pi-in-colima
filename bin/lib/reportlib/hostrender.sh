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
  report_landing_notes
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
  report_landing_notes
  return 0
}
report_landing_notes() {
  local marker="$ROOT/.sandcastle/landing-refused.json" kind tickets
  [ -r "$marker" ] || return 0
  kind="$(sed -nE 's/.*"kind":"([^"]*)".*/\1/p' "$marker" | head -n 1)"
  tickets="$(sed -nE 's/.*"tickets":\[([^]]*)\].*/\1/p' "$marker" | head -n 1)"
  report_mark REFUSED 'landing' "the run's landing was refused (kind ${kind:-unknown}, tickets ${tickets:-none}) — ready-for-human: the run exited 3; follow the handoff comment on each ticket, then merge afk/staging yourself"
  return 0
}
