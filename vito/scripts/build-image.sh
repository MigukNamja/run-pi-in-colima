#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO="$(cd "$HERE/../.." && pwd -P)"
LOG="$REPO/tmp/build-vito-image.log"
mkdir -p "$REPO/tmp"
exec > >(tee "$LOG") 2>&1

TAG=""
fail() { printf 'FAIL: %s\n' "$1"; printf 'RESULT: FAIL %s\n' "$TAG"; exit 1; }

printf '== vito image build — log: %s\n' "$LOG"
printf '== worktree HEAD: %s\n' "$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" merge-base --is-ancestor 89c67fe2 HEAD || fail "89c67fe2 (the tools manifest) is not in this tree — run this inside the task worktree"

printf '== docker: '
command -v docker >/dev/null 2>&1 || fail "docker is not on PATH (start colima first)"
docker info --format 'server {{.ServerVersion}} arch {{.Architecture}}' 2>/dev/null || fail "docker daemon unreachable (start colima first)"

FORK="$REPO/.scratch/cezar-build-$(date +%Y%m%d-%H%M%S)"
printf '== forking the cezar fork at a pinned sha: %s\n' "$FORK"
if command -v gh >/dev/null 2>&1; then
  gh repo clone MigukNamja/cezar-fork "$FORK" -- --branch vito || fail "gh repo clone of MigukNamja/cezar-fork failed"
else
  git clone --branch vito https://github.com/MigukNamja/cezar-fork "$FORK" || fail "git clone of MigukNamja/cezar-fork failed"
fi
SHA="$(git -C "$FORK" rev-parse HEAD)"
[ -z "$(git -C "$FORK" status --porcelain)" ] || fail "fresh fork clone is dirty"
printf '== fork sha: %s\n' "$SHA"

printf '== building (apt + npm + github + pypi downloads; 5-10 min unattended)\n'
bash "$REPO/vito/cezar-image/build.sh" "$SHA" "$FORK" || fail "image build refused or failed (see above)"
TAG="vito-cezar:${SHA:0:12}"

printf '== smoke: the built image, tools from the manifest\n'
while IFS='|' read -r name kind version rest; do
  case "$kind" in
    apt) continue ;;
    release)
      out="$(docker run --rm --entrypoint /bin/bash "$TAG" -c "$name --version 2>&1 | head -1")"
      case "$out" in *"$version"*) printf 'ok  %s %s\n' "$name" "$out" ;; *) fail "$name: want $version, got: $out" ;; esac
      ;;
    *)
      check="$(printf '%s' "$rest" | awk -F'|' '{print $7}')"
      [ "$check" = "-" ] && check=""
      out="$(docker run --rm --entrypoint /bin/bash "$TAG" -c "$name ${check:---version} 2>&1 | head -1")"
      [ -n "$out" ] || fail "$name: no version output"
      printf 'ok  %s %s\n' "$name" "$out"
      ;;
  esac
done < <(grep -v -e '^\s*#' -e '^\s*$' "$REPO/vito/cezar/lib/tools.list")

docker run --rm --entrypoint /bin/bash "$TAG" -c 'command -v bash git jq curl python3 >/dev/null' \
  || fail "apt-layer tools missing from the image"
printf 'ok  apt layer (bash git jq curl python3)\n'

printf '== smoke: the entry refuses to start without its secrets export\n'
rc=0; out="$(docker run --rm "$TAG" 2>&1)" || rc=$?
[ "$rc" -ne 0 ] || fail "the entry started without CEZ_SECRETS_EXPORT"
case "$out" in *CEZ_SECRETS_EXPORT*) printf 'ok  entry refusal: %s\n' "$(printf '%s' "$out" | head -1)" ;; *) fail "entry refused for the wrong reason: $out" ;; esac

rm -rf "$FORK"
printf 'RESULT: PASS %s\n' "$TAG"
