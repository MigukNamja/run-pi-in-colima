# imagebuild.sh — build-if-needed policy for the sandbox images (issue #60).
# ONE module for the algorithm that used to live as four hand-copied blocks
# (the installer's AFK + interactive steps and both launcher heredocs):
# hash the inputs, compare with the hash file, skip if the image exists and
# the hash matches, build via sandcastle, verify the image exists, and only
# then let the caller commit the hash. Messaging and smoke batteries stay at
# the call sites (deliberate asymmetry: the installer runs the full battery,
# bin/afk.sh a one-container quick check, bin/tui.sh none); the hash formula
# and the freshness predicate live HERE so the installer and the launchers
# can never disagree. Shipped into provisioned repos next to the launchers
# (envcheck.sh/herdrrelease.sh precedent); sourced by bin/init-repo.sh,
# bin/afk.sh and bin/tui.sh.
#
# set -euo pipefail note: image_up_to_date RETURNS a status — call it only in
# a condition context (if / elif / && / ||), never as a bare statement.

# image_tag_from_runner RUNNER_FILE
#   Prints the sandbox imageName pinned in a generated runner file (main.mts
#   / tui.mts) — the launcher must build exactly the tag the runner uses.
#   Prints nothing (caller dies on empty) when the runner pins no imageName.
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

# image_up_to_date IMAGE HASHFILE HASH
#   Freshness predicate: exits 0 iff the image exists AND the hash file
#   exists AND it still holds HASH (i.e. the last build saw exactly these
#   inputs). Condition context only — see the set -e note above.
image_up_to_date() {
  docker image inspect "$1" >/dev/null 2>&1 \
    && [[ -f "$2" ]] && [[ "$(<"$2")" == "$3" ]]
}

# image_build IMAGE [DOCKERFILE]
#   Builds via sandcastle and verifies the image exists afterwards (dies
#   otherwise — a missing image after a "successful" build means the tag
#   went somewhere else; this refusal rendering is module-owned, like
#   envcheck's die). Pass DOCKERFILE for repo-root-context builds
#   (Dockerfile.afk); omit it for the default .sandcastle/ context. The
#   tag is ALWAYS passed explicitly (--image-name) — same value the runner
#   pins; nothing relies on sandcastle's name derivation.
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

# image_hash_write HASHFILE HASH
#   Commits the hash — the caller's signal that build + verification + its
#   smoke battery ALL passed (hash written only after a fully verified
#   build, so a failed build retries next time).
image_hash_write() {
  printf '%s\n' "$2" > "$1"
}
