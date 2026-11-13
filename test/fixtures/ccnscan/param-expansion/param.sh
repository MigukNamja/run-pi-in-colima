with_params() {
  local name="${1:-{none}}"
  local len="${#name}"
  if [ -z "$name" ]; then
    echo "${len}"
  fi
}
