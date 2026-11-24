IMAGEBUILD_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

source "$IMAGEBUILD_DIR/pimirror.sh" || return 1

source "$IMAGEBUILD_DIR/../repowisepin.sh" || return 1

source "$IMAGEBUILD_DIR/imagebuildlib/build.sh" || return 1

source "$IMAGEBUILD_DIR/imagebuildlib/smoke.sh" || return 1

source "$IMAGEBUILD_DIR/imagebuildlib/pistate.sh" || return 1

source "$IMAGEBUILD_DIR/imagebuildlib/frontend.sh" || return 1

GITLEAKS_VERSION=8.30.1

repowise_ci_pin() {
  repowise_pin
}

image_smoke_afk() {
  local img="$1"
  printf '==> Smoke test: gh + perms + entrypoint + git credential inside %s ...\n' "$img"
  docker run --pull=never --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent -e GITLEAKS_EXPECT="$GITLEAKS_VERSION" "$img" -c '
    gh --version >/dev/null 2>&1 || exit 2
    test -x /usr/local/bin/sandcastle-entrypoint.sh || exit 4
    test -w /home/agent/.pi/agent && test ! -e /home/agent/.pi/agent/models.json && test -w /home/agent/.sandcastle-config || exit 3
    pi --version >/dev/null 2>&1 || echo "WARNING: pi --version failed in the image" >&2
    case "$(gitleaks version 2>&1)" in "v$GITLEAKS_EXPECT"|"$GITLEAKS_EXPECT") ;; *) exit 6 ;; esac
    printf "protocol=https\nhost=github.com\n\n" | GH_TOKEN=smoke-dummy git-credential-sandcastle get | grep -qx "password=smoke-dummy" || exit 5
    printf "protocol=https\nhost=evil.example\n\n" | GH_TOKEN=smoke-dummy git-credential-sandcastle get | grep -q . && exit 5
    git config --system --get credential.helper | grep -qx sandcastle || exit 5
    git config --system --get-regexp "^url\\..*insteadof$" | grep -q "https://github.com/" || exit 5
  ' || { printf 'ERROR: smoke test failed in %s (gh=2, perms=3, entrypoint=4, git credential=5, gitleaks=6) — inspect: docker run --rm --entrypoint sh %s\n' "$img" "$img" >&2; exit 1; }
  printf '==> smoke test passed (gh present, gitleaks pinned version present, pi config dir writable, config not baked, entrypoint wrapper in place, git credential wired).\n'
  local rw_pin
  rw_pin="$(repowise_ci_pin)" \
    || { printf 'ERROR: cannot read the repowise pin from the AFK image template — the repowise smoke cannot verify the pin\n' >&2; exit 1; }
  [[ -n "$rw_pin" ]] \
    || { printf 'ERROR: the AFK image template declares no repowise pin — the repowise smoke cannot verify the pin\n' >&2; exit 1; }
  printf '==> Smoke test: repowise pinned version + offline init inside %s (--network none) ...\n' "$img"
  docker run --pull=never --rm --network none --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent -e REPOWISE_EXPECT="$rw_pin" -e DO_NOT_TRACK=1 "$img" -c '
    case "$(repowise --version 2>&1)" in *"version $REPOWISE_EXPECT"*) ;; *) exit 6 ;; esac
    d="$(mktemp -d)" && cd "$d" && git init -q . || exit 8
    repowise init >/dev/null 2>&1 || exit 8
    test -f .repowise/config.yaml || exit 8
  ' || { printf 'ERROR: repowise smoke failed in %s (version mismatch=6, offline init=8) — inspect: docker run --rm --network none --entrypoint sh %s\n' "$img" "$img" >&2; exit 1; }
  printf '==> repowise smoke passed (pinned repowise on PATH, init builds its index with no network).\n'
  smoke_actionlint "$img"
}

image_refuse_build() {
  if docker image inspect "$1" >/dev/null 2>&1; then
    printf 'ERROR: sandbox image %s is out of date (pi CLI pin or image inputs drifted) and a launch never builds — rebuild beforehand: bin/afk.sh --rebuild\n' "$1" >&2
  else
    printf 'ERROR: sandbox image %s is missing and a launch never builds or pulls — build it beforehand: bin/afk.sh --rebuild\n' "$1" >&2
  fi
  exit 1
}

image_ensure() {
  local img="$1" df="$2" epi="${3:-}" hashf="$4" pistate="${5:-}" rebuild="${6:-0}"
  local builddf="${7-$2}"
  local h manifest="" drifted=0 force
  h="$(image_hash_compute "$df" ${epi:+"$epi"})" \
    || { printf 'ERROR: image hash compute failed on %s — cannot decide rebuild freshness; check the file and hashing tools, then re-run.\n' "$df" >&2; exit 1; }
  if [[ -n "$pistate" ]]; then
    manifest="$(pi_state_manifest "$df")"
    pi_state_fresh "$pistate" "$manifest" || drifted=1
  fi
  if image_ensure_skip_build "$img" "$hashf" "$h" "$rebuild" "$pistate" "$manifest"; then
    printf '==> image %s is up to date — skipping build. (Force a rebuild: rm %s)\n' "$img" "$hashf"
    return 0
  fi
  [[ "${IMAGE_NO_BUILD:-0}" -eq 0 ]] || image_refuse_build "$img"
  force="$rebuild"
  if [[ "$drifted" -eq 1 ]]; then
    force=1
    printf '==> Host pi state changed since the last build — forcing a cache-defeating rebuild (#153):\n'
    pi_state_diff "$pistate" "$manifest"
  fi
  printf '==> Building image %s (dockerfile: %s)…\n' "$img" "$df"
  image_build_maybe_forced "$img" "$force" "$builddf"
  image_ensure_smoke "$img"
  image_hash_write "$hashf" "$h"
  [[ -z "$pistate" ]] || pi_state_write "$pistate" "$manifest"
  printf '==> wrote %s%s (next run skips the build).\n' "$hashf" "${pistate:+ + $pistate}"
}

image_ensure_skip_build() {
  local img="$1" hashf="$2" h="$3" rebuild="$4" pistate="$5" manifest="$6"
  [[ "$rebuild" -eq 0 ]] || return 1
  image_up_to_date "$img" "$hashf" "$h" || return 1
  if [[ -n "$pistate" ]]; then
    pi_state_fresh "$pistate" "$manifest" || return 1
  fi
  return 0
}
