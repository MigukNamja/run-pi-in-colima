# imagebuild.sh — build-if-needed policy for the sandbox images (issue #60):
# hash the inputs, compare with the hash file, skip if the image exists and
# the hash matches, build via sandcastle, verify, and only then let the
# caller commit the hash. One module (replaced four hand-copied blocks); the
# hash formula and the freshness predicate live HERE so the installer and
# the launchers can never disagree; messaging and smoke batteries stay at
# the call sites (installer: full battery; afk: one-container check; tui:
# none). Shipped next to the launchers; sourced by bin/init-repo.sh,
# bin/afk.sh and bin/tui.sh.
#
# pi-state freshness gate (issue #153): the hash inputs (Dockerfile bytes +
# entrypoint.sh, ADR-0007) cannot see REGISTRY drift — pi and the npm
# pi-packages float at build time (`npm install -g`, `pi install`), so an
# image whose Dockerfile never changes bakes them frozen forever. The
# pi_state_* functions give the launchers a second, launch-side freshness
# signal: a manifest of the host's pi version + the baked packages'
# host-installed versions, recorded in .sandcastle/.pi-state[-afk] only after
# a verified build. A host `pi update` / `pi update --extensions` changes the
# manifest → the next launch rebuilds — and MUST take the forced path
# (image_build_forced), because docker's layer cache keys on the command
# string, never the registry: a cached rebuild would replay the frozen
# `pi install` layer and then record the new state, hiding the staleness.
# The manifest is launch-side state, never an image input (ADR-0007
# untouched) and never a hash input — the hash formula keeps matching what
# older provisions hashed.
#
# set -euo pipefail note: image_up_to_date RETURNS a status — call it only in a
# condition context (if / elif / && / ||), never as a bare statement.

# The pinned-name parse has ONE owner (#59 pattern): the rendered tokens are
# version-pinned (ADR-0010), and pi_state_manifest strips them through
# pimirror_strip_version — the same parse the re-pin itself uses — never a
# second copy that could disagree about what a "name" is (#232).
IMAGEBUILD_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$IMAGEBUILD_DIR/pimirror.sh" || return 1

# image_tag_from_runner RUNNER_FILE — prints the sandbox imageName pinned in
#   a generated runner file (main.mts / tui.mts); the launcher must build
#   exactly the tag the runner uses. Prints nothing (caller dies on empty)
#   when the runner pins no imageName.
image_tag_from_runner() {
  sed -nE 's/.*imageName:[[:space:]]*"([^"]+)".*/\1/p' "$1" | head -n 1
}

# image_hash_compute FILE...
#   Prints the image-input hash: sha256 over the byte-concatenation of
#   FILE... in the given order (cat | shasum -a 256, falling back to
#   sha256sum). The formula and the input ORDER are load-bearing: they must
#   keep matching what older provisions hashed, or every user's next run
#   rebuilds both images for no reason. Callers own the input list; do not
#   reorder inputs between call sites.
image_hash_compute() {
  [[ $# -ge 1 ]] || { printf 'ERROR: image_hash_compute needs at least one input file\n' >&2; return 1; }
  if command -v shasum >/dev/null 2>&1; then
    cat "$@" | shasum -a 256 | awk '{print $1}'
  else
    cat "$@" | sha256sum | awk '{print $1}'
  fi
}

# image_up_to_date IMAGE HASHFILE HASH — freshness predicate: exits 0 iff
#   the image exists AND the hash file exists AND it still holds HASH (the
#   last build saw exactly these inputs). Condition context only.
image_up_to_date() {
  docker image inspect "$1" >/dev/null 2>&1 \
    && [[ -f "$2" ]] && [[ "$(<"$2")" == "$3" ]]
}

# image_build IMAGE [DOCKERFILE] — builds via sandcastle and verifies the
#   image exists afterwards (dies otherwise: a missing image after a
#   "successful" build means the tag went somewhere else; module-owned
#   refusal rendering, like envcheck's die). Pass DOCKERFILE for
#   repo-root-context builds (Dockerfile.afk); omit it for the default
#   .sandcastle/ context. The tag is ALWAYS passed explicitly (--image-name)
#   — same value the runner pins; nothing relies on name derivation.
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

# image_cache_defeat IMAGE — best-effort layer-cache defeat for --rebuild
# (#153 Barrier B). sandcastle runs plain `docker build` — no --no-cache and
# no passthrough (dist-verified); a hand-rolled `docker build --no-cache`
# would fork the one build path the installer and launchers share (#60).
# Docker reuses a layer on parent-chain + command match; with the LEGACY
# builder each step's cache record is an untagged intermediate reachable
# from the STILL-TAGGED image, so builder prune (unreferenced-only)
# reclaims 0B against a tagged image (observed 2026-10-21) and the build
# replays: same ID, nothing re-executes, `RUN … pi install` frozen. rmi -f
# drops the tag and — unless a container pins the image — the pinned chain
# with it; builder prune -f clears a BuildKit store (invisible to rmi, and
# it survives even a MANUAL rmi, so prune runs even when the tag is absent;
# host-wide (prune can evict OTHER projects' cache; force-flag accepted). The ID check decides.
image_cache_defeat() {
  local img="$1"
  docker rmi -f "$img" >/dev/null 2>&1 || true
  docker builder prune -f >/dev/null 2>&1 || true
}

# image_build_forced IMAGE [DOCKERFILE] — defeat, build via image_build, then
# REFUSE to pass a cache replay off as a rebuild. Arbiter = the image ID:
# every re-executed step stamps a fresh creation time into the config
# (nothing in this repo's build inputs pins SOURCE_DATE_EPOCH), so a true
# rebuild cannot reproduce the old ID. Unchanged ID = replay — usual cause:
# containers (running or stopped) still reference the image, so rmi could
# only untag. Dies naming cause + remedy; a missing pre-build image (first
# build) skips the comparison. Callers write the hash only after this — a
# "rebuild" that didn't rebuild never counts as fresh.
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

# image_build_maybe_forced IMG FORCE [DOCKERFILE] — the launchers' ONE build
#   call: FORCE=1 takes the cache-defeating, ID-verified forced path (#153 —
#   the human's --rebuild, OR pi-state drift, which a cached replay would
#   silently swallow); FORCE=0 the plain hash-stale build.
image_build_maybe_forced() {
  if [[ "${2:-0}" -eq 1 ]]; then image_build_forced "$1" "${3:-}"; else image_build "$1" "${3:-}"; fi
}

# pi_state_packages DOCKERFILE — prints the npm pi-packages the image bakes,
#   one per line, parsed from the rendered `pi install` loop line (the
#   install-time render of __NPM_EXTENSIONS__; interactiveslice.sh line).
#   Empty output for a Dockerfile without the loop (Dockerfile.afk — the AFK
#   image bakes no packages), so the same manifest call scopes itself per
#   image. The parse is pinned against the real rendered template
#   (test/imagebuild.test.mjs) — a template reshuffle that breaks it must
#   surface there, not as silently-blind drift detection.
pi_state_packages() {
  [[ -f "$1" ]] || { printf 'ERROR: pi_state_packages needs the rendered Dockerfile: %s\n' "$1" >&2; return 1; }
  sed -nE 's/^RUN cd \/home\/agent && for p in (.*) ; do pi install "npm:\$p".*/\1/p' "$1" \
    | tr -d '"' | tr ' ' '\n' | sed '/^$/d'
}

# pi_state_manifest DOCKERFILE — prints the host pi-state manifest: one
#   `pi-core <version>` line plus one `pkg <name> <version>` line per baked
#   package, in Dockerfile order. The rendered tokens are version-pinned
#   (ADR-0010); the version is stripped through pimirror_strip_version (the
#   pin module's own parse — #232) before the lookup, because the host's
#   install lives under the BARE name (node_modules/<name@version> never
#   exists) and the manifest records the bare name with its host-installed
#   version — so the drift diff compares versions, not pin text. Versions
#   come from the host's pi package root (~/.pi/agent/npm/node_modules —
#   pi's user scope, mirrored in the image); anything unresolvable records
#   `absent` — never fatal: a host without pi on PATH, or without a package
#   installed, yields a stable manifest that simply differs when that
#   changes. This manifest is the drift SIGNAL, not the image's content —
#   the image floats to the registry at build time; the recorded host state
#   is what the rebuild trigger keys on (host changed since last build →
#   re-float).
pi_state_manifest() {
  local df="$1" p name pkgjson vline ver
  local pi_ver="absent"
  pi_ver="$(pi --version 2>/dev/null)" || pi_ver="absent"
  printf 'pi-core %s\n' "$pi_ver"
  while IFS= read -r p; do
    [[ -n "$p" ]] || continue
    name="$(pimirror_strip_version "$p")"  # scope-safe: @scope/pkg survives, name@1.2.3 → name
    ver="absent"
    pkgjson="$HOME/.pi/agent/npm/node_modules/$name/package.json"
    if [[ -f "$pkgjson" ]]; then
      # First "version" key in the file = the package's own (npm-written
      # package.json shapes: pretty-printed or compact — anchor-free match
      # covers both; dependencies carry ranges, never a "version" key).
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
#   signal that the build + verification passed (written only after the hash,
#   so a failed build never counts the state fresh).
pi_state_write() {
  printf '%s\n' "$2" > "$1"
}

# pi_state_diff STATEFILE MANIFEST — renders the drift for the rebuild
#   notice: a unified diff of what the last build saw vs. the host now; a
#   missing state file shows the full manifest instead. Best-effort and
#   never failing (diff's differences-exit is swallowed) — information only.
pi_state_diff() {
  if [[ -f "$1" ]]; then
    diff "$1" <(printf '%s\n' "$2") 2>/dev/null | sed 's/^/  /' || true
  else
    printf '%s\n' "$2" | sed 's/^/  /'
  fi
}

# image_hash_write HASHFILE HASH
#   Commits the hash — the caller's signal that build + verification + its
#   smoke battery ALL passed (hash written only after a fully verified
#   build, so a failed build retries next time).
image_hash_write() {
  printf '%s\n' "$2" > "$1"
}
