with_subst() {
  local n
  n=$(printf '%s\n' "$1" | grep -c '}')
  if [ "$n" -gt 0 ]; then
    echo "$n"
  fi
}
