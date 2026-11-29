image_ensure_smoke() {
  [[ -n "${IMAGE_SMOKE:-}" ]] || return 0
  declare -F "$IMAGE_SMOKE" >/dev/null 2>&1 \
    || { printf 'ERROR: IMAGE_SMOKE names no smoke battery: %s\n' "$IMAGE_SMOKE" >&2; exit 1; }
  "$IMAGE_SMOKE" "$1"
}
