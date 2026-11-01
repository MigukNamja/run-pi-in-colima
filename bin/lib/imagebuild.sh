
IMAGEBUILD_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$IMAGEBUILD_DIR/pimirror.sh" || return 1

image_tag_from_runner() {
  sed -nE 's/.*imageName:[[:space:]]*"([^"]+)".*/\1/p' "$1" | head -n 1
}

image_hash_compute() {
  [[ $# -ge 1 ]] || { printf 'ERROR: image_hash_compute needs at least one input file\n' >&2; return 1; }
  if command -v shasum >/dev/null 2>&1; then
    cat "$@" | shasum -a 256 | awk '{print $1}'
  else
    cat "$@" | sha256sum | awk '{print $1}'
  fi
}

image_up_to_date() {
  docker image inspect "$1" >/dev/null 2>&1 \
    && [[ -f "$2" ]] && [[ "$(<"$2")" == "$3" ]]
}

image_build() {
  local img="$1" df="${2:-}"
  if [[ -n "$df" ]]; then
    npx --yes @ai-hero/sandcastle docker build-image --dockerfile "$df" --image-name "$img"
  else
    npx --yes @ai-hero/sandcastle docker build-image --image-name "$img"
  fi
  docker image inspect "$img" >/dev/null 2>&1 \
    || { printf 'ERROR: built image %s not found — see the build output above.\n' "$img" >&2; exit 1; }
}

image_cache_defeat() {
  local img="$1"
  docker rmi -f "$img" >/dev/null 2>&1 || true
  docker builder prune -f >/dev/null 2>&1 || true
}

image_build_forced() {
  local img="$1" df="${2:-}" old new
  old="$(docker image inspect --format '{{.Id}}' "$img" 2>/dev/null || true)"
  image_cache_defeat "$img"
  image_build "$img" "$df"
  new="$(docker image inspect --format '{{.Id}}' "$img" 2>/dev/null || true)"
  if [[ -n "$old" && "$new" == "$old" ]]; then
    printf 'ERROR: --rebuild replays cached layers — image %s ID unchanged (%s).\n' "$img" "$old" >&2
    printf '  Usual cause: containers or other tags still reference the image — rmi only untag.\n' >&2
    printf '  Remedy: docker ps -a --filter ancestor=%s  # then docker rm those, re-run --rebuild\n' "$img" >&2
    printf '  (Genuinely byte-identical rebuilds are rare, reproducible-build only — then just launch.)\n' >&2
    exit 1
  fi
}

image_build_maybe_forced() {
  if [[ "${2:-0}" -eq 1 ]]; then image_build_forced "$1" "${3:-}"; else image_build "$1" "${3:-}"; fi
}

pi_state_packages() {
  [[ -f "$1" ]] || { printf 'ERROR: pi_state_packages needs the rendered Dockerfile: %s\n' "$1" >&2; return 1; }
  sed -nE 's/^RUN cd \/home\/agent && for p in (.*) ; do pi install "npm:\$p".*/\1/p' "$1" \
    | tr -d '"' | tr ' ' '\n' | sed '/^$/d'
}

pi_state_manifest() {
  local df="$1" p name pkgjson vline ver
  local pi_ver="absent"
  pi_ver="$(pi --version 2>/dev/null)" || pi_ver="absent"
  printf 'pi-core %s\n' "$pi_ver"
  while IFS= read -r p; do
    [[ -n "$p" ]] || continue
    name="$(pimirror_strip_version "$p")"
    ver="absent"
    pkgjson="$HOME/.pi/agent/npm/node_modules/$name/package.json"
    if [[ -f "$pkgjson" ]]; then
      vline="$(grep -m1 -E '"version"[[:space:]]*:' "$pkgjson" 2>/dev/null)" || vline=""
      if [[ -n "$vline" ]]; then
        ver="$(printf '%s\n' "$vline" | sed -E 's/^.*"version"[[:space:]]*:[[:space:]]*"?([^",]*)"?.*/\1/')"
        [[ -n "$ver" ]] || ver="absent"
      fi
    fi
    printf 'pkg %s %s\n' "$name" "$ver"
  done < <(pi_state_packages "$df")
}

# pi_state_fresh STATEFILE MANIFEST — pi-state freshness predicate: exits 0
#   iff the state file exists AND still holds MANIFEST (the last build saw
#   exactly this host state). A missing state file is NEVER fresh: unknown
#   baked state → forced rebuild (this is how pre-#153 images, the frozen
#   ones the issue is about, get refreshed on first launch). Condition
#   context only — same contract as image_up_to_date.
pi_state_fresh() {
  [[ -f "$1" ]] && [[ "$(<"$1")" == "$2" ]]
}

# pi_state_write STATEFILE MANIFEST — commits the manifest; the caller's
pi_state_write() {
  printf '%s\n' "$2" > "$1"
}

pi_state_diff() {
  if [[ -f "$1" ]]; then
    diff "$1" <(printf '%s\n' "$2") 2>/dev/null | sed 's/^/  /' || true
  else
    printf '%s\n' "$2" | sed 's/^/  /'
  fi
}

image_hash_write() {
  printf '%s\n' "$2" > "$1"
}
