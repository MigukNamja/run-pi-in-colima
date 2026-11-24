actionlint_ci_pin() {
  sed -nE 's,.*releases/download/v([0-9.]+)/actionlint_.*,\1,p' \
    "$IMAGEBUILD_DIR/../../../.github/actions/install-actionlint/action.yml" | head -n 1
}

smoke_actionlint() {
  local img="$1" al_pin
  al_pin="$(actionlint_ci_pin)" \
    || { printf 'ERROR: cannot read the actionlint version from the composite action — the smoke cannot verify the pin\n' >&2; exit 1; }
  [[ -n "$al_pin" ]] \
    || { printf 'ERROR: no actionlint version found in the composite action — the smoke cannot verify the pin\n' >&2; exit 1; }
  printf '==> Smoke test: actionlint pinned version inside %s (--network none) ...\n' "$img"
  docker run --pull=never --rm --network none --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent -e ACTIONLINT_EXPECT="$al_pin" "$img" -c '
    case "$(actionlint --version 2>&1)" in "$ACTIONLINT_EXPECT"*) ;; *) exit 6 ;; esac
  ' || { printf 'ERROR: actionlint smoke failed in %s (version mismatch=6) — inspect: docker run --rm --network none --entrypoint sh %s\n' "$img" "$img" >&2; exit 1; }
  printf '==> actionlint smoke passed (pinned actionlint on PATH).\n'
}

image_ensure_smoke() {
  [[ -n "${IMAGE_SMOKE:-}" ]] || return 0
  declare -F "$IMAGE_SMOKE" >/dev/null 2>&1 \
    || { printf 'ERROR: IMAGE_SMOKE names no smoke battery: %s\n' "$IMAGE_SMOKE" >&2; exit 1; }
  "$IMAGE_SMOKE" "$1"
}
