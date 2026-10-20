#!/usr/bin/env bash
# afk.sh — one command to kick off an AFK (headless) sandcastle run.
#
#   ./bin/afk.sh            build the image if needed, then run the queue
#   ./bin/afk.sh --rebuild  force the image rebuild even if up to date
#   npm run afk             alias for ./bin/afk.sh
#
# Preflights docker + .sandcastle/.env via the key gate's module
# (bin/lib/envcheck.sh — one rule, three thin adapters): permissions (0600,
# fail-closed, #126), every key the copied providers' models.json declares
# (collect-all), GH_TOKEN — never echoed — and the module-owned agreement
# check (models.json's declared references == the key names baked into this
# launcher; ""/!command/literal refuse; spec §4.3). Builds the AFK image from
# Dockerfile.afk only when its inputs changed (hash: .image-build-hash-afk,
# the same build-if-needed module (bin/lib/imagebuild.sh) bin/init-repo.sh
# sources, so the two never disagree), smoke-tests a fresh build (baked
# models.json must be byte-identical to the sandbox copy),
# then execs main.mts. run() never builds (spec §4) and main.mts pins the image
# tag, so the tag is parsed FROM main.mts — the launcher cannot build a tag the
# runner won't use. Keys come only from .sandcastle/.env; host env is never
# inherited (main.mts deletes the leak paths itself).
set -euo pipefail

G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; O=$'\033[0m'
info() { printf '%s\n' "${G}==>${O} $*"; }
warn() { printf '%s\n' "${Y}WARNING:${O} $*" >&2; }
die()  { printf '%s\n' "${R}ERROR:${O} $*" >&2; exit 1; }
usage() { awk 'NR==1{next} /^#/{sub(/^# ?/,"");print;next}{exit}' "$0"; }

cd "$(dirname "${BASH_SOURCE[0]}")/.."          # repo root

REBUILD=0; ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rebuild) REBUILD=1 ;;
    -h|--help) usage; exit 0 ;;
    *) ARGS+=("$1") ;;                          # forwarded to main.mts verbatim
  esac; shift
done

# --- preflight: docker + the key gate (values never echoed; same matrix as init-repo.sh)
command -v docker >/dev/null 2>&1 || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
docker info >/dev/null 2>&1 || die "docker daemon unreachable — is colima running? (colima start)"

ENVF=.sandcastle/.env MODELS=.sandcastle/models.json
source bin/lib/envcheck.sh \
  || die "bin/lib/envcheck.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
env_check_permissions "$ENVF"            # fail-closed 0600 + existence (#126; was warn-only parity, #114)
env_require_provider_keys "$ENVF" GREENPT_API_KEY TENSORX_API_KEY   # collect-all: one refusal names every bad key
env_require_key "$ENVF" GH_TOKEN         # the AFK slice's token — byte-identical refusal since #56
env_assert_key_agreement "$MODELS" GREENPT_API_KEY TENSORX_API_KEY  # module-owned (#126): ""/!command/literal refuse; declared refs == baked names
grep -q 'gh issue list' .sandcastle/prompt.md 2>/dev/null \
  || warn ".sandcastle/prompt.md has no 'gh issue list' snippet (blank template?) — the run would start with an empty task."

# --- inputs; image tag parsed from the runner (single source of truth) -----------
MAIN=.sandcastle/main.mts DF=.sandcastle/Dockerfile.afk HASHF=.sandcastle/.image-build-hash-afk
[[ -f $MAIN ]] || die "$MAIN missing — run bin/init-repo.sh to provision."
[[ -f $DF && -f $MODELS ]] || die "AFK image inputs missing ($DF / $MODELS) — run bin/init-repo.sh."
source bin/lib/imagebuild.sh \
  || die "bin/lib/imagebuild.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
IMG="$(image_tag_from_runner "$MAIN")"
[[ -n $IMG ]] || die "no sandbox imageName in $MAIN — re-run bin/init-repo.sh (the launcher builds exactly the tag the runner uses)."
H="$(image_hash_compute "$DF" "$MODELS")"

# --- build ONE-TIME / only when inputs changed (hash written only after a
# --- fully verified build, so a failed build retries next time) ------------------
if [[ $REBUILD -eq 0 ]] && image_up_to_date "$IMG" "$HASHF" "$H"; then
  info "AFK image $IMG is up to date — skipping build. (Force: ./bin/afk.sh --rebuild)"
else
  info "Building AFK image $IMG (dockerfile: $DF, context: repo root)…"
  image_build "$IMG" "$DF"

  # Smoke test — shape check + container probes (a bad rebuild must fail
  # here, not burn a headless run). pi --version is warn-only, as before.
  # Credential shapes (literal/!command/empty, #91/#113) were already refused
  # pre-build by the module's env_assert_key_agreement (#126) — the smoke
  # test's baked-copy check below only proves the copy is byte-identical.
  info "Smoke test: pi config + gh + perms inside $IMG ..."
  # The baked models.json must be byte-identical to the sandbox copy (copy-all
  # #91: every provider, loopback-translated) — stronger than a single-provider
  # ref assertion and provider-agnostic.
  docker run --rm --entrypoint cat --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMG" /home/agent/.pi/agent/models.json \
    | cmp -s - "$MODELS" \
    || die "baked models.json differs from $MODELS — inspect: docker run --rm --entrypoint cat $IMG /home/agent/.pi/agent/models.json"
  docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMG" -c '
    gh --version >/dev/null 2>&1 || exit 2
    test -w /home/agent/.pi/agent && test -w /home/agent/.pi/agent/models.json || exit 3
    pi --version >/dev/null 2>&1 || echo "WARNING: pi --version failed in the image" >&2
  ' || die "smoke test failed in $IMG (gh=2, perms=3) — inspect: docker run --rm --entrypoint sh $IMG"
  info "smoke test passed (models.json baked byte-identical, gh present, pi config writable)."
  image_hash_write "$HASHF" "$H"
  info "wrote $HASHF (next run skips the build)."
fi

# --- AFK: works the ticket queue headlessly --------------------------------------
info "AFK run starting (image: $IMG): npx tsx .sandcastle/main.mts"
exec npx --yes tsx .sandcastle/main.mts "${ARGS[@]+"${ARGS[@]}"}"
