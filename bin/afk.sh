#!/usr/bin/env bash
# afk.sh — one command to kick off an AFK (headless) sandcastle run.
#
#   ./bin/afk.sh            build the image if needed, then run the queue
#   ./bin/afk.sh --rebuild  force the image rebuild even if up to date
#   npm run afk             alias for ./bin/afk.sh
#
# Preflights docker + .sandcastle/.env (GREENPT_API_KEY, GH_TOKEN — never
# echoed), builds the AFK image from Dockerfile.afk only when its inputs
# changed (hash: .image-build-hash-afk, the same formula bin/init-repo.sh
# uses, so the two never disagree), smoke-tests a fresh build in ONE container,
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
for k in GREENPT_API_KEY GH_TOKEN; do
  case "$(env_secret_problem "$ENVF" "$k")" in
    missing)     die "missing $k in $ENVF — edit it (0600, gitignored) and paste the key, then re-run." ;;
    placeholder) die "placeholder $k in $ENVF — paste the real key unquoted (quoted/padded placeholders like KEY=\"PASTE_…\" are caught too), then re-run." ;;
  esac
done
[[ "$(stat -c '%a' "$ENVF" 2>/dev/null || stat -f '%Lp' "$ENVF" 2>/dev/null)" == 600 ]] \
  || warn "$ENVF is not 0600 — chmod 600 $ENVF."
grep -q 'gh issue list' .sandcastle/prompt.md 2>/dev/null \
  || warn ".sandcastle/prompt.md has no 'gh issue list' snippet (blank template?) — the run would start with an empty task."

# --- inputs; image tag parsed from the runner (single source of truth) -----------
MAIN=.sandcastle/main.mts DF=.sandcastle/Dockerfile.afk MODELS=.sandcastle/models.json HASHF=.sandcastle/.image-build-hash-afk
[[ -f $MAIN ]] || die "$MAIN missing — run bin/init-repo.sh to provision."
[[ -f $DF && -f $MODELS ]] || die "AFK image inputs missing ($DF / $MODELS) — run bin/init-repo.sh."
IMG="$(sed -nE 's/.*imageName:[[:space:]]*"([^"]+)".*/\1/p' "$MAIN" | head -n 1)"
[[ -n $IMG ]] || die "no sandbox imageName in $MAIN — re-run bin/init-repo.sh (the launcher builds exactly the tag the runner uses)."
H="$(cat "$DF" "$MODELS" | { command -v shasum >/dev/null 2>&1 && shasum -a 256 || sha256sum; } | awk '{print $1}')"

# --- build ONE-TIME / only when inputs changed (hash written only after a
# --- fully verified build, so a failed build retries next time) ------------------
if [[ $REBUILD -eq 0 ]] && docker image inspect "$IMG" >/dev/null 2>&1 \
   && [[ -f $HASHF ]] && [[ "$(<"$HASHF")" == "$H" ]]; then
  info "AFK image $IMG is up to date — skipping build. (Force: ./bin/afk.sh --rebuild)"
else
  info "Building AFK image $IMG (dockerfile: $DF, context: repo root)…"
  npx --yes @ai-hero/sandcastle docker build-image --dockerfile "$DF" --image-name "$IMG"
  docker image inspect "$IMG" >/dev/null 2>&1 || die "built image $IMG not found — see the build output."

  # Smoke test — ONE container for all four checks (a bad rebuild must fail
  # here, not burn a headless run). pi --version is warn-only, as before.
  REF="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).providers.greenpt.apiKey)' "$MODELS")"
  RE='^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$'
  [[ $REF =~ $RE ]] || die "$MODELS greenpt.apiKey is NOT an env-var reference — literal keys must never be baked (use \"\${GREENPT_API_KEY}\"; the value lives in $ENVF)."
  # M9 (#39): re-check the var NAME at launch — a hand-edited models.json
  # pointing at another name would pass the shape check and fail auth at
  # first request (the runner's no-inheritance guards delete only the wired
  # names). Fail here, not mid-run.
  REF_NAME="$(printf '%s' "$REF" | sed -E 's/^\$\{?([A-Za-z_][A-Za-z0-9_]*).*/\1/')"
  [[ "$REF_NAME" == "GREENPT_API_KEY" ]] \
    || die "$MODELS greenpt.apiKey references \${$REF_NAME} — only \${GREENPT_API_KEY} is supported (the runner's no-inheritance guards are wired to that name). Fix $MODELS (re-run bin/init-repo.sh if unsure)."
  info "Smoke test: pi config + gh + perms inside $IMG ..."
  docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent -e REF="$REF" "$IMG" -c '
    node -e "const g=require(\"/home/agent/.pi/agent/models.json\").providers.greenpt;
             if(!g||!g.baseUrl||g.apiKey!==process.env.REF)process.exit(1)" || exit 1
    gh --version >/dev/null 2>&1 || exit 2
    test -w /home/agent/.pi/agent && test -w /home/agent/.pi/agent/models.json || exit 3
    pi --version >/dev/null 2>&1 || echo "WARNING: pi --version failed in the image" >&2
  ' || die "smoke test failed in $IMG (node=1, gh=2, perms=3) — inspect: docker run --rm --entrypoint sh $IMG"
  info "smoke test passed (models.json baked with an env-var ref, gh present, pi config writable)."
  printf '%s\n' "$H" > "$HASHF"
  info "wrote $HASHF (next run skips the build)."
fi

# --- AFK: works the ticket queue headlessly --------------------------------------
info "AFK run starting (image: $IMG): npx tsx .sandcastle/main.mts"
exec npx --yes tsx .sandcastle/main.mts "${ARGS[@]+"${ARGS[@]}"}"
