with_db() {
  if [[ -f "$1" && -d "$2" ]]; then
    echo both
  fi
  [[ -f "$1" -a -d "$2" ]] && echo and
}
