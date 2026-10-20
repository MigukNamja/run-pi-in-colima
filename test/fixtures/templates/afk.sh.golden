#!/usr/bin/env bash
# afk.sh — one command to kick off an AFK (headless) sandcastle run.
#
#   ./bin/afk.sh            build the image if needed, then run the queue
#   ./bin/afk.sh --rebuild  force the image rebuild even if up to date
#   npm run afk             alias for ./bin/afk.sh
#
# Preflights docker + .sandcastle/.env (every key the copied providers'
# models.json declares, plus GH_TOKEN — never echoed), asserts three-way
# equality between models.json's declared references and the key names baked
# into this launcher (spec §4.3), builds the AFK image from Dockerfile.afk only
# when its inputs changed (hash: .image-build-hash-afk, the same
# build-if-needed module (bin/lib/imagebuild.sh) bin/init-repo.sh sources, so
# the two never disagree), smoke-tests a fresh build (baked models.json must
# be byte-identical to the sandbox copy),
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

# --- preflight: docker + keys (values never echoed; same matrix as init-repo.sh)
command -v docker >/dev/null 2>&1 || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
docker info >/dev/null 2>&1 || die "docker daemon unreachable — is colima running? (colima start)"

ENVF=.sandcastle/.env
[[ -f $ENVF ]] || die "$ENVF missing — copy .sandcastle/.env.example, paste the keys (0600, gitignored), then re-run."
source bin/lib/envcheck.sh \
  || die "bin/lib/envcheck.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
for k in GREENPT_API_KEY TENSORX_API_KEY GH_TOKEN; do
  env_require_key "$ENVF" "$k"
done
[[ "$(stat -c '%a' "$ENVF" 2>/dev/null || stat -f '%Lp' "$ENVF" 2>/dev/null)" == 600 ]] \
  || warn "$ENVF is not 0600 — chmod 600 $ENVF."
grep -q 'gh issue list' .sandcastle/prompt.md 2>/dev/null \
  || warn ".sandcastle/prompt.md has no 'gh issue list' snippet (blank template?) — the run would start with an empty task."

# --- inputs; image tag parsed from the runner (single source of truth) -----------
MAIN=.sandcastle/main.mts DF=.sandcastle/Dockerfile.afk MODELS=.sandcastle/models.json HASHF=.sandcastle/.image-build-hash-afk
[[ -f $MAIN ]] || die "$MAIN missing — run bin/init-repo.sh to provision."
[[ -f $DF && -f $MODELS ]] || die "AFK image inputs missing ($DF / $MODELS) — run bin/init-repo.sh."
# Empty-string apiKey parity (#113): the installer's parse owner refuses an
# empty-string credential (empty_credential — pi rejects the entire file at
# run start with 'invalid_state — zero models'). The launcher refuses it too,
# BEFORE any image build — the baked-copy collector below treats "" as "no
# credential declared", which would bake the broken file and fail late
# exactly where the design promises fail-early. The keyless sentinel and an
# absent apiKey field stay verbatim and non-fatal (#91 soft shapes).
EMPTY_KEYED="$(node -e '
  const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  for (const [name, p] of Object.entries(m.providers || {})) {
    if (p && typeof p === "object" && p.apiKey === "") process.stdout.write(name + "\0");
  }
' "$MODELS" 2>/dev/null | tr '\0' ' ')" || EMPTY_KEYED=""
EMPTY_KEYED="${EMPTY_KEYED% }"
if [[ -n "$EMPTY_KEYED" ]]; then
  die "$MODELS has an empty-string apiKey (provider(s): $EMPTY_KEYED) — pi rejects the entire file at run start ('invalid_state — zero models'), so this launcher refuses it before any image build. Set \"apiKey\": \"\${<PROVIDER>_API_KEY}\" (the key value goes in .sandcastle/.env) or remove the field, then re-run."
fi
# Three-way equality (spec §4.3, #91): the key names the sandbox models.json
# declares must be exactly the ones baked into this launcher (the installer
# derived them from the same file and validated them canonical at install
# time). A hand-edited models.json pointing at a new name would silently
# miss its no-inheritance guard — fail here, not mid-run. Ref-shape
# classification goes through envcheck.sh's env_var_ref_name — one owner.
DECLARED="$(node -e '
  const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  for (const p of Object.values(m.providers || {})) {
    const k = p && typeof p.apiKey === "string" ? p.apiKey : "";
    if (k) process.stdout.write(k + "\0");
  }
' "$MODELS" 2>/dev/null | while IFS= read -r -d '' v; do
  n="$(env_var_ref_name "$v")" || n=""
  if [[ -n "$n" ]]; then printf '%s\n' "$n"; fi
done | sort | tr '\n' ' ')" || DECLARED=""
DECLARED="${DECLARED% }"
EXPECTED="$(printf '%s\n' GREENPT_API_KEY TENSORX_API_KEY | sort | tr '\n' ' ')"; EXPECTED="${EXPECTED% }"
[[ "$DECLARED" == "$EXPECTED" ]] \
  || die "$MODELS declares key refs [$DECLARED] but this launcher was built for [$EXPECTED] — re-run bin/init-repo.sh (models.json, the guards and both launchers must agree)."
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
  # Copy-all (#91): EVERY provider's credential must be a shape the scaffold
  # serves — an env-var reference, the keyless sentinel, or no credential at
  # all. Literal keys and !commands must never be baked (models.json is a
  # git-tracked artifact); the installer refuses them at install time — this
  # re-check catches hand edits before a rebuild bakes them.
  # re-check catches hand edits before a rebuild bakes them. Ref-shape
  # classification goes through envcheck.sh's env_var_ref_name (one owner);
  # node only collects the raw credentials.
  BAD_BAKED="$(node -e '
    const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    for (const [name, p] of Object.entries(m.providers || {})) {
      const raw = p && typeof p === "object" ? p.apiKey : undefined;
      if (raw === undefined) continue;                          // no apiKey field — nothing to bake (#91 soft shape; empty strings die pre-build, #113)
      if (raw === "no key required") continue;                  // keyless sentinel — nothing to bake
      process.stdout.write(name + "\0" + raw + "\0");
    }
  ' "$MODELS" 2>/dev/null | while IFS= read -r -d '' name && IFS= read -r -d '' raw; do
    n="$(env_var_ref_name "$raw")" || n=""
    if [[ -z "$n" ]]; then printf '%s\n' "$name"; fi
  done)" || BAD_BAKED=""
  if [[ -n "$BAD_BAKED" ]]; then
    die "$MODELS has a provider credential that is neither an env-var reference nor the keyless sentinel — literal keys and !commands must never be baked. Fix ~/.pi/agent/models.json (re-run bin/init-repo.sh)."
  fi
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
