PIMIRROR_DOCKERFILE_PAYLOAD="tui-run/src/pipatch-cli.mjs" PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS="bin/lib/tpl/ghfetch.sh.tpl" PIMIRROR_DOCKERFILE_PAYLOAD_GITCRED="bin/lib/tpl/gitcred.sh.tpl"
PIMIRROR_DOCKERFILE_PAYLOAD_TS_TRIAL="bin/lib/tpl/tstrial.sh.tpl" PIMIRROR_DOCKERFILE_PAYLOAD_HOLD="bin/lib/tpl/hold.sh.tpl" PIMIRROR_DOCKERFILE_PAYLOAD_PIWORK="bin/lib/tpl/piwork.sh.tpl" PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS_RUN="bin/lib/tpl/gitleaks.tpl"
PIMIRROR_TPL_SHA_DOCKERFILE="eec775849189f09f298ace5fdda6ac811938c1f4358b7216294c40f6e3497f74"
PIMIRROR_TPL_SHA_DOCKERFILE_AFK="3959fc636968fd6a1bdbe17d142599585245b8d1ed460f964de26bd5b93bc7ae"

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
