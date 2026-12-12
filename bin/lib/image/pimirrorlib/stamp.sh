PIMIRROR_STAMP_DOCKERFILE_INPUTS=(
  bin/lib/slice/tpl/Dockerfile.tpl
  PIMIRROR_DOCKERFILE_PAYLOAD PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS PIMIRROR_DOCKERFILE_PAYLOAD_GITCRED
  PIMIRROR_DOCKERFILE_PAYLOAD_HOLD PIMIRROR_DOCKERFILE_PAYLOAD_PIWORK
  PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS_RUN
  bin/lib/image/pimirrorlib/stampepoch
)
PIMIRROR_STAMP_AFK_INPUTS=(
  bin/lib/slice/tpl/Dockerfile.afk.tpl
  PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS PIMIRROR_DOCKERFILE_PAYLOAD_GITCRED
  bin/lib/image/pimirrorlib/stampepoch
)

pimirror_stamp_sha() {
  local root="$1" f path
  local -a files=()
  shift
  for f in "$@"; do
    path="$f"
    [[ "$f" == PIMIRROR_* ]] && path="${!f}"
    [[ -f "$root/$path" ]] || return 0
    files+=("$root/$path")
  done
  if command -v shasum >/dev/null 2>&1; then
    cat "${files[@]}" | shasum -a 256 | awk '{print $1}'
  else
    cat "${files[@]}" | sha256sum | awk '{print $1}'
  fi
}

pimirror_stamp_valid() {
  [[ "$PIMIRROR_TPL_SHA_DOCKERFILE" =~ ^[0-9a-f]{64}$ && "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK" =~ ^[0-9a-f]{64}$ ]]
}

pimirror_stamp_derive() {
  local root="$1" values="$2"
  PIMIRROR_TPL_SHA_DOCKERFILE="$(pimirror_stamp_sha "$root" "${PIMIRROR_STAMP_DOCKERFILE_INPUTS[@]}")"
  PIMIRROR_TPL_SHA_DOCKERFILE_AFK="$(pimirror_stamp_sha "$root" "${PIMIRROR_STAMP_AFK_INPUTS[@]}")"
  [[ -n "$PIMIRROR_TPL_SHA_DOCKERFILE" && -n "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK" ]] && return 0
  PIMIRROR_TPL_SHA_DOCKERFILE="" PIMIRROR_TPL_SHA_DOCKERFILE_AFK=""
  [[ -f "$values" ]] || return 0
  source "$values"
  pimirror_stamp_valid && return 0
  PIMIRROR_TPL_SHA_DOCKERFILE="" PIMIRROR_TPL_SHA_DOCKERFILE_AFK=""
  printf 'pimirror: %s holds empty or partial stamp values — re-run bin/init-repo.sh to re-ship it.\n' "$values" >&2
  return 1
}

pimirror_stamp_values_print() {
  pimirror_stamp_valid \
    || { printf 'pimirror: cannot derive the render stamps from the template sources — nothing to ship.\n' >&2; return 1; }
  printf 'PIMIRROR_TPL_SHA_DOCKERFILE="%s"\nPIMIRROR_TPL_SHA_DOCKERFILE_AFK="%s"\n' \
    "$PIMIRROR_TPL_SHA_DOCKERFILE" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"
}

pimirror_stamp_read() {
  local file="$1" got=""
  [[ -f "$file" ]] && got="$(sed -nE 's/^# render stamp: tpl [^ ]+ sha256:([0-9a-f]{64}).*/\1/p' "$file" | head -n 1)"
  printf '%s' "$got"
}
