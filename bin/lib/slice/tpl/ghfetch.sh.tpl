#!/bin/sh
set -eu
[ $# -ge 4 ] && [ $# -le 5 ] || {
  printf "usage: ghfetch <owner/repo> <tag> <asset> <dest> [sha256]\n" >&2
  exit 2
}
REPO="$1"; TAG="$2"; ASSET="$3"; DEST="$4"; WANT="${5:-}"
DIRECT="https://github.com/$REPO/releases/download/$TAG/$ASSET"
API_TAG="https://api.github.com/repos/$REPO/releases/tags/$TAG"
API_ASSET_URL=""
VIA=""
fail_fetch() {
  printf "ghfetch: FAILED to download %s (tag %s) - direct URL and API fallback both failed; nothing was installed\n" "$ASSET" "$TAG" >&2
  printf "ghfetch:   direct URL tried: %s\n" "$DIRECT" >&2
  printf "ghfetch:   api tag URL tried: %s\n" "$API_TAG" >&2
  if [ -n "$API_ASSET_URL" ]; then
    printf "ghfetch:   api asset URL tried: %s\n" "$API_ASSET_URL" >&2
  fi
  exit 1
}
fail_sha() {
  printf "ghfetch: sha256 mismatch for %s (tag %s) - the downloaded bytes do not match the pinned digest; refusing to install\n" "$ASSET" "$TAG" >&2
  exit 1
}
GOT=""
i=0
while :; do
  i=$((i + 1))
  if curl -fsSL -o "$DEST" "$DIRECT"; then
    GOT=1; VIA=direct
    break
  fi
  rm -f "$DEST"
  [ "$i" -lt 6 ] || break
  sleep 5
done
if [ -z "$GOT" ]; then
  API_ID="$(curl -fsSL "$API_TAG" | jq -r --arg name "$ASSET" ".assets[] | select(.name == \$name) | .id" | head -n 1)" || API_ID=""
  if [ -n "$API_ID" ] && [ "$API_ID" != "null" ]; then
    API_ASSET_URL="https://api.github.com/repos/$REPO/releases/assets/$API_ID"
    if curl -fsSL -H "Accept: application/octet-stream" -o "$DEST" "$API_ASSET_URL"; then
      GOT=1; VIA=api
    else
      rm -f "$DEST"
    fi
  fi
fi
[ -n "$GOT" ] || fail_fetch
if [ -n "$WANT" ]; then
  if ! printf "%s  %s\n" "$WANT" "$DEST" | sha256sum -c -; then
    rm -f "$DEST"
    fail_sha
  fi
fi
printf "ghfetch: %s (tag %s) fetched via %s\n" "$ASSET" "$TAG" "$VIA"
