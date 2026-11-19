afkreport_banner() {
  local detail=""
  [[ -n "${3:-}" ]] && detail="    $3"$'\n'
  printf '\n%s\n%s\n%s%s\n\n' "$AFKREPORT_RULE" "$1" "$detail" "$AFKREPORT_RULE" >> "$2"
  return 0
}

afkreport_plural() {
  if [[ "$1" -eq 1 ]]; then printf '%s' "$2"; else printf '%s' "$3"; fi
  return 0
}

afkreport_numbers() {
  printf '%s' "$1" | awk -F'\t' '!seen[$1]++ { print $1 }'
}
