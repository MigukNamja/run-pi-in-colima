
stat_size() {
  local s
  s="$(stat -c %s "$1" 2>/dev/null)" && { printf '%s\n' "$s"; return 0; }
  s="$(stat -f %z "$1" 2>/dev/null)" && { printf '%s\n' "$s"; return 0; }
  return 1
}
