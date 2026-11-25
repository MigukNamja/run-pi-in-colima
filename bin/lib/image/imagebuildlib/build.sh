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
  local -a extra=()
  local IFS=$' \t\n'
  read -r -a extra <<<"${IMAGE_BUILD_ARGS:-}" || true
  if [[ -n "$df" ]]; then
    npx --offline --no @ai-hero/sandcastle docker build-image --dockerfile "$df" --image-name "$img" ${extra[@]+"${extra[@]}"}
  else
    npx --offline --no @ai-hero/sandcastle docker build-image --image-name "$img" ${extra[@]+"${extra[@]}"}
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

image_hash_write() {
  printf '%s\n' "$2" > "$1"
}

image_label_stamp() {
  local img="$1" baked="$2" label="$3" cid
  cid="$(docker create --pull=never "$img")" \
    || { printf 'ERROR: stamping %s onto %s failed — docker create refused; relaunch retries the stamp (bin/afk.sh).\n' "$label" "$img" >&2; return 1; }
  docker commit --change "LABEL $label=$baked" "$cid" "$img" >/dev/null \
    || { docker rm -f "$cid" >/dev/null 2>&1; printf 'ERROR: stamping %s onto %s failed — see the docker output above; relaunch retries the stamp (bin/afk.sh).\n' "$label" "$img" >&2; return 1; }
  docker rm -f "$cid" >/dev/null 2>&1 || true
}
