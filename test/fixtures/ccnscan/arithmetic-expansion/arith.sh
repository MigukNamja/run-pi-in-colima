with_arith() {
  local total=$((1 + 2))
  while [ "$total" -gt 10 ]; do
    total=$(( total - 1 ))
  done
  echo "$(( total * 2 ))"
}
