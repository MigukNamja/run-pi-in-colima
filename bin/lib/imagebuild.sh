
IMAGEBUILD_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$IMAGEBUILD_DIR/pimirror.sh" || return 1

GITLEAKS_VERSION=8.30.1

FRONTEND_LOCKFILE="vito/front-end/package-lock.json"
FRONTEND_BAKED_MARKER="/home/agent/node_modules/.vito-front-end-lockfile-sha256"
FRONTEND_LABEL="vito.front-end.lockfile-sha256"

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
    npx --yes @ai-hero/sandcastle docker build-image --dockerfile "$df" --image-name "$img" ${extra[@]+"${extra[@]}"}
  else
    npx --yes @ai-hero/sandcastle docker build-image --image-name "$img" ${extra[@]+"${extra[@]}"}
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

repowise_ci_pin() {
  sed -nE 's/^[[:space:]]*REPOWISE_VERSION:[[:space:]]*"([^"]+)".*/\1/p' \
    "$IMAGEBUILD_DIR/../../.github/workflows/quality-gate.yml" | head -n 1
}

actionlint_ci_pin() {
  sed -nE 's,.*releases/download/v([0-9.]+)/actionlint_.*,\1,p' \
    "$IMAGEBUILD_DIR/../../.github/actions/install-actionlint/action.yml" | head -n 1
}

image_smoke_afk() {
  local img="$1"
  printf '==> Smoke test: gh + perms + entrypoint + git credential inside %s ...\n' "$img"
  docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent -e GITLEAKS_EXPECT="$GITLEAKS_VERSION" "$img" -c '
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
    || { printf 'ERROR: cannot read REPOWISE_VERSION from the quality-gate workflow — the repowise smoke cannot verify the pin\n' >&2; exit 1; }
  [[ -n "$rw_pin" ]] \
    || { printf 'ERROR: REPOWISE_VERSION not found in the quality-gate workflow — the repowise smoke cannot verify the pin\n' >&2; exit 1; }
  printf '==> Smoke test: repowise pinned version + offline init inside %s (--network none) ...\n' "$img"
  docker run --rm --network none --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent -e REPOWISE_EXPECT="$rw_pin" -e DO_NOT_TRACK=1 "$img" -c '
    case "$(repowise --version 2>&1)" in *"version $REPOWISE_EXPECT"*) ;; *) exit 6 ;; esac
    d="$(mktemp -d)" && cd "$d" && git init -q . || exit 8
    repowise init >/dev/null 2>&1 || exit 8
    test -f .repowise/config.yaml || exit 8
  ' || { printf 'ERROR: repowise smoke failed in %s (version mismatch=6, offline init=8) — inspect: docker run --rm --network none --entrypoint sh %s\n' "$img" "$img" >&2; exit 1; }
  printf '==> repowise smoke passed (pinned repowise on PATH, init builds its index with no network).\n'
  smoke_actionlint "$img"
}

smoke_actionlint() {
  local img="$1" al_pin
  al_pin="$(actionlint_ci_pin)" \
    || { printf 'ERROR: cannot read the actionlint version from the composite action — the smoke cannot verify the pin\n' >&2; exit 1; }
  [[ -n "$al_pin" ]] \
    || { printf 'ERROR: no actionlint version found in the composite action — the smoke cannot verify the pin\n' >&2; exit 1; }
  printf '==> Smoke test: actionlint pinned version inside %s (--network none) ...\n' "$img"
  docker run --rm --network none --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent -e ACTIONLINT_EXPECT="$al_pin" "$img" -c '
    case "$(actionlint --version 2>&1)" in "$ACTIONLINT_EXPECT"*) ;; *) exit 6 ;; esac
  ' || { printf 'ERROR: actionlint smoke failed in %s (version mismatch=6) — inspect: docker run --rm --network none --entrypoint sh %s\n' "$img" "$img" >&2; exit 1; }
  printf '==> actionlint smoke passed (pinned actionlint on PATH).\n'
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

image_ensure_smoke() {
  [[ -n "${IMAGE_SMOKE:-}" ]] || return 0
  declare -F "$IMAGE_SMOKE" >/dev/null 2>&1 \
    || { printf 'ERROR: IMAGE_SMOKE names no smoke battery: %s\n' "$IMAGE_SMOKE" >&2; exit 1; }
  "$IMAGE_SMOKE" "$1"
}

frontend_baked_read() {
  docker run --rm --entrypoint /bin/cat "$1" "$FRONTEND_BAKED_MARKER" 2>/dev/null || true
}

frontend_label_read() {
  local v
  v="$(docker image inspect --format "{{index .Config.Labels \"$FRONTEND_LABEL\"}}" "$1" 2>/dev/null || true)"
  [[ "$v" == "<no value>" ]] && v=""
  printf '%s\n' "$v"
}

frontend_label_stamp() {
  local img="$1" baked="$2" dir
  dir="$(mktemp -d)" \
    || { printf 'ERROR: mktemp failed — cannot stamp %s onto %s. Re-run the launcher; the stamp is retried at every launch.\n' "$FRONTEND_LABEL" "$img" >&2; return 1; }
  printf 'FROM %s\nLABEL %s=%s\n' "$img" "$FRONTEND_LABEL" "$baked" > "$dir/Dockerfile"
  docker build -q -t "$img" "$dir" >/dev/null \
    || { rm -rf "$dir"; printf 'ERROR: stamping %s onto %s failed — see the docker output above; relaunch retries the stamp (bin/afk.sh).\n' "$FRONTEND_LABEL" "$img" >&2; return 1; }
  rm -rf "$dir"
}

frontend_bake_stage() {
  [[ -f "$FRONTEND_LOCKFILE" ]] || return 0
  cat <<'AFK_FRONTEND_BAKE'
COPY vito/front-end/package.json vito/front-end/package-lock.json /tmp/fe-bake/
RUN set -e; \
    cd /tmp/fe-bake; \
    FE_LOCK_SHA="$(sha256sum package-lock.json | awk '{print $1}')"; \
    npm_config_cache=/tmp/npm-cache-fe npm ci --no-audit --no-fund --loglevel=error; \
    mv node_modules /home/agent/node_modules; \
    printf '%s\n' "$FE_LOCK_SHA" > /home/agent/node_modules/.vito-front-end-lockfile-sha256; \
    chown -R "$AGENT_UID:$AGENT_GID" /home/agent/node_modules; \
    cd /; rm -rf /tmp/fe-bake /tmp/npm-cache-fe
AFK_FRONTEND_BAKE
}

frontend_tree_ensure() {
  local img="$1" df="$2" h label baked
  [[ -f "$FRONTEND_LOCKFILE" ]] \
    || { printf '==> %s is absent — this repo ships no front end, so the AFK image bakes no front-end tree and there is nothing to check (ADR-0049 row 8).\n' "$FRONTEND_LOCKFILE"; return 0; }
  h="$(image_hash_compute "$FRONTEND_LOCKFILE")" \
    || { printf 'ERROR: front-end lockfile hash failed on %s — check the file and hashing tools, then relaunch (bin/afk.sh).\n' "$FRONTEND_LOCKFILE" >&2; exit 1; }
  label="$(frontend_label_read "$img")"
  [[ "$label" == "$h" ]] && return 0
  baked="$(frontend_baked_read "$img")"
  if [[ "$baked" == "$h" ]]; then
    printf "==> stamping the image's baked vito/front-end tree (lockfile %s) as label %s ...\n" "$h" "$FRONTEND_LABEL"
    frontend_label_stamp "$img" "$baked" || exit 1
    return 0
  fi
  printf "==> vito/front-end lockfile %s does not match the image's baked tree (%s) — rebuilding %s once ...\n" "$h" "${baked:-none}" "$img"
  image_build "$img" "$df"
  image_ensure_smoke "$img"
  baked="$(frontend_baked_read "$img")"
  if [[ "$baked" != "$h" ]]; then
    printf "ERROR: capability refusal: the rebuilt image's baked vito/front-end tree (lockfile %s) does not match %s (sha256 %s) — the lockfile moved while the image was building. Let it land, then re-run the launcher (bin/afk.sh); the next run rebuilds once and re-stamps.\n" "${baked:-none}" "$FRONTEND_LOCKFILE" "$h" >&2
    exit 1
  fi
  frontend_label_stamp "$img" "$baked" || exit 1
  printf '==> image %s now carries the vito/front-end lockfile %s (label %s) — the next launch skips the tree check.\n' "$img" "$baked" "$FRONTEND_LABEL"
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
