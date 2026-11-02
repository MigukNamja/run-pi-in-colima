# clean.sh — `--clean` uninstall helpers (issue #41, M5), extracted so tests
# can exercise them offline: test/clean.test.mjs. Uninstall must remove
# everything bin/init-repo.sh put into the repo WITHOUT touching
# user-authored content it didn't add:
#   - npm scripts: only the installer-added `afk` and `sandcastle` keys are
#     deleted from package.json; every other script (and the rest of the
#     file) survives;
#   - root .dockerignore: the installer MERGED required entries into any
#     existing file (#35, append-only), so --clean strips exactly those
#     lines; the file is removed entirely only when nothing else remains —
#     a user-authored .dockerignore keeps its own lines.

# clean_npm_scripts FILE
#   Deletes the scripts.afk and scripts.sandcastle keys from the package.json
#   at FILE (if present). Prints the removed names, space-separated (empty
#   output when nothing matched). Node-based (no npm run needed) and offline.
clean_npm_scripts() {
  local file="$1" removed=""
  [[ -f "$file" ]] || { printf '\n'; return 0; }
  removed="$(SA_FILE="$file" node -e '
    const fs = require("fs");
    const p = JSON.parse(fs.readFileSync(process.env.SA_FILE, "utf8"));
    const removed = [];
    if (p.scripts) {
      for (const k of ["afk", "sandcastle"]) {
        if (p.scripts[k] !== undefined) { delete p.scripts[k]; removed.push(k); }
      }
    }
    if (removed.length) fs.writeFileSync(process.env.SA_FILE, JSON.stringify(p, null, 2) + "\n");
    process.stdout.write(removed.join(" "));
  ')" || return 1
  printf '%s\n' "$removed"
}

# clean_dockerignore FILE ENTRY...
#   Strips exactly the given lines from FILE (whole-line match — mirrors the
#   append-only, exact-line semantics of ensure_dockerignore in
#   bin/lib/dockerignore.sh, so only installer-added lines are removed).
#   Prints one status token: "absent" (no file), "untouched" (no entry
#   matched — pure user file), "removed" (file stripped empty → deleted), or
#   "trimmed" (user lines kept, installer lines stripped).
clean_dockerignore() {
  local file="$1"; shift
  [[ -f "$file" ]] || { printf 'absent\n'; return 0; }
  local tmp line entry keep changed=0
  tmp="$(mktemp "${TMPDIR:-/tmp}/cleandi.XXXXXX")" || return 1
  while IFS= read -r line || [[ -n "$line" ]]; do
    keep=1
    for entry in "$@"; do
      if [[ "$line" == "$entry" ]]; then keep=0; changed=1; break; fi
    done
    [[ $keep -eq 1 ]] && printf '%s\n' "$line" >> "$tmp"
  done < "$file"
  if [[ $changed -eq 0 ]]; then
    rm -f "$tmp"
    printf 'untouched\n'
    return 0
  fi
  if ! grep -q '[^[:space:]]' "$tmp"; then
    rm -f "$tmp" "$file"
    printf 'removed\n'
    return 0
  fi
  mv "$tmp" "$file" || { rm -f "$tmp"; return 1; }
  printf 'trimmed\n'
}
