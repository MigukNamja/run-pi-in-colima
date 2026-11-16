PIMIRROR_DOCKERFILE_PAYLOAD="tui-run/src/pipatch-cli.mjs"
PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS="bin/lib/tpl/ghfetch.sh.tpl"
PIMIRROR_TPL_SHA_DOCKERFILE="720cef677a9db5fb4f8a2189df4fb02f73a74b23c5a9af8964ffdd23dc915e99"
PIMIRROR_TPL_SHA_DOCKERFILE_AFK="834be6f1368875da5f772a0748dc8df664565026f546e8d6be013c3caeb0d79e"

PIMIRROR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$PIMIRROR_DIR/pimirrorlib/pkg.sh" || return 1
source "$PIMIRROR_DIR/pimirrorlib/drift.sh" || return 1
source "$PIMIRROR_DIR/pimirrorlib/refresh.sh" || return 1

pimirror_stamp_line() {
  printf '# ADR-0010 render stamp: tpl %s sha256:%s — template changed? run bin/init-repo.sh\n' "$1" "$2"
}

pimirror_stamp_append() {
  local file="$1" tmp line
  if [[ -f "$file" ]] && grep -q '^# ADR-0010 render stamp: ' "$file"; then
    tmp="$(mktemp "${file%/*}/.pimirror.XXXXXX")" || { printf 'pimirror: mktemp failed next to %s\n' "$file" >&2; return 1; }
    grep -v '^# ADR-0010 render stamp: ' "$file" > "$tmp" || true
    mv -f "$tmp" "$file"
  fi
  pimirror_stamp_line "$2" "$3" >> "$file"
}

pimirror_stamp_ok() {
  local file="$1" want="$2" got=""
  if [[ -f "$file" ]]; then
    got="$(sed -nE 's/^# ADR-0010 render stamp: tpl [^ ]+ sha256:([0-9a-f]{64}).*/\1/p' "$file" | head -n 1)"
  fi
  if [[ "$got" != "$want" ]]; then
    printf 'pimirror: %s rendered from an older template (stamp: %s, expected: %s) — run bin/init-repo.sh to re-render.\n' "$file" "${got:-none}" "$want" >&2
    return 1
  fi
}
