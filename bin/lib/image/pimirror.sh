PIMIRROR_DOCKERFILE_PAYLOAD="tui-run/src/pipatch-cli.mjs" PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS="bin/lib/slice/tpl/ghfetch.sh.tpl" PIMIRROR_DOCKERFILE_PAYLOAD_GITCRED="bin/lib/slice/tpl/gitcred.sh.tpl"
PIMIRROR_DOCKERFILE_PAYLOAD_HOLD="bin/lib/slice/tpl/hold.sh.tpl" PIMIRROR_DOCKERFILE_PAYLOAD_PIWORK="bin/lib/slice/tpl/piwork.sh.tpl" PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS_RUN="bin/lib/slice/tpl/gitleaks.tpl"

PIMIRROR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$PIMIRROR_DIR/pimirrorlib/stamp.sh" || return 1
source "$PIMIRROR_DIR/pimirrorlib/pkg.sh" || return 1
source "$PIMIRROR_DIR/pimirrorlib/drift.sh" || return 1
source "$PIMIRROR_DIR/pimirrorlib/refresh.sh" || return 1

pimirror_stamp_derive "$(cd "$PIMIRROR_DIR/../../.." && pwd)" "$PIMIRROR_DIR/pimirrorlib/stampvalues.sh" || return 1

pimirror_stamp_line() {
  printf '# render stamp: tpl %s sha256:%s — template changed? run bin/init-repo.sh\n' "$1" "$2"
}

pimirror_stamp_append() {
  local file="$1" tmp line
  if [[ -f "$file" ]] && grep -q '^# render stamp: ' "$file"; then
    tmp="$(mktemp "${file%/*}/.pimirror.XXXXXX")" || { printf 'pimirror: mktemp failed next to %s\n' "$file" >&2; return 1; }
    local keeprc=0
    grep -v '^# render stamp: ' "$file" > "$tmp" || keeprc=$?
    if [[ $keeprc -gt 1 || ( $keeprc -eq 1 && ! -s "$tmp" ) ]]; then
      printf 'pimirror: %s could not be rewritten without its stamp (rc %s) — the render keeps the stale stamp\n' "$file" "$keeprc" >&2
      rm -f "$tmp"
      return 1
    fi
    mv -f "$tmp" "$file"
  fi
  pimirror_stamp_line "$2" "$3" >> "$file"
}

pimirror_stamp_ok() {
  local file="$1" want="$2" got=""
  got="$(pimirror_stamp_read "$file")"
  [[ -n "$want" && "$got" == "$want" ]] && return 0
  printf 'pimirror: %s rendered from an older template (stamp: %s, expected: %s) — run bin/init-repo.sh to re-render; an empty expected value means no template sources and no bin/lib/image/pimirrorlib/stampvalues.sh.\n' "$file" "${got:-none}" "${want:-none}" >&2
  return 1
}
