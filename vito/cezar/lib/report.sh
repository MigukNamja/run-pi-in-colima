MISSING=0

rep() {
  printf '%-8s %-12s %s\n' "$1" "$2" "$3"
  if [ "$1" = missing ]; then
    MISSING=$((MISSING + 1))
  fi
  return 0
}

pin_const() {
  sed -n "s/^export const $1 = \"\\([0-9.]*\\)\";.*/\\1/p" "$VITO_ROOT/afk-run/src/afksync/afksync-base.mjs" | head -n 1
}

node_pin() {
  sed -n 's/^FROM node:\([0-9]*\).*/\1/p' "$VITO_ROOT/bin/lib/slice/tpl/Dockerfile.afk.tpl" | head -n 1
}

ver_ge() {
  local a="$1" b="$2" am an bm bn
  am="${a%%.*}"; an="${a#*.}"; an="${an%%.*}"
  bm="${b%%.*}"; bn="${b#*.}"; bn="${bn%%.*}"
  [ "$am" -gt "$bm" ] || { [ "$am" -eq "$bm" ] && [ "$an" -ge "$bn" ]; }
}

first_version() {
  grep -oE '[0-9]+\.[0-9]+(\.[0-9]+)?' | head -n 1
}
