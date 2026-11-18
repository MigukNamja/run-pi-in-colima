# statsize.sh — host-side file-size collection for bin/init-repo.sh's
# interactive smoke test (issue #36, M3), extracted so tests can exercise it
# offline: test/statsize.test.mjs. The old inline line tried BSD syntax
# first (`stat -f %z`), which on GNU/Linux exits 1 WHILE printing a
# filesystem status dump to stdout — the command substitution captured
# dump + size concatenated, the in-container wc -c check misparsed, and the
# installer died with "Extension smoke test failed" after a wasted image
# build.

# stat_size FILE
# Prints FILE's size in bytes. GNU-first (`stat -c %s`), BSD fallback
# (`stat -f %z`) — the same order as the proven AFK-side preflight in
# bin/afk.sh. Each attempt is captured separately and its output is printed
# only when that attempt SUCCEEDS, so a failed first attempt can never leak
# partial output into the result (the one-liner `$(a || b)` form does not
# have this property — a's stdout is captured even when a fails). Exits 1 if
# no dialect works (callers only invoke this on `[[ -f ]]`-verified files,
# so a failure is a real error and fails closed under the installer's
# `set -e`).
stat_size() {
  local s
  s="$(stat -c %s "$1" 2>/dev/null)" && { printf '%s\n' "$s"; return 0; }
  s="$(stat -f %z "$1" 2>/dev/null)" && { printf '%s\n' "$s"; return 0; }
  return 1
}
