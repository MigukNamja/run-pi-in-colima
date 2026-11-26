#!/usr/bin/env bash
set -euo pipefail

install_release() {
  local name="$1" version="$2" tag="$3" repo="$4" asset="$5" binpath="$6" sha_x64="$7" sha_arm64="$8"
  local arch sha url tmp
  case "$(uname -s)/$(uname -m)" in
    Linux/x86_64) arch=x86_64; sha="$sha_x64" ;;
    Linux/aarch64|Linux/arm64) arch=aarch64; sha="$sha_arm64" ;;
    *) printf 'install: no %s build for %s\n' "$name" "$(uname -sm)" >&2; return 1 ;;
  esac
  [ -n "$sha" ] || { printf 'install: no pinned sha256 for %s %s on %s\n' "$name" "$version" "$arch" >&2; return 1; }
  asset="${asset/\{v\}/$version}"
  asset="${asset/\{arch\}/$arch}"
  url="https://github.com/$repo/releases/download/$tag/$asset"
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/cezar-release.XXXXXX")" || return 1
  if ! curl -fsSL -o "$tmp/tool.tgz" "$url"; then
    printf 'install: %s download failed (%s)\n' "$name" "$url" >&2
    rm -rf "$tmp"
    return 1
  fi
  if [ "$(sha256_of "$tmp/tool.tgz")" != "$sha" ]; then
    printf 'install: %s sha256 mismatch (%s)\n' "$name" "$url" >&2
    rm -rf "$tmp"
    return 1
  fi
  binpath="${binpath/\{v\}/$version}"
  binpath="${binpath/\{arch\}/$arch}"
  if ! tar -xzf "$tmp/tool.tgz" -C "$tmp" "$binpath"; then
    printf 'install: %s archive does not carry %s\n' "$name" "$binpath" >&2
    rm -rf "$tmp"
    return 1
  fi
  mkdir -p "${CEZAR_BIN_DIR:-$HOME/.local/bin}"
  install -m 0755 "$tmp/$binpath" "${CEZAR_BIN_DIR:-$HOME/.local/bin}/$name" || { rm -rf "$tmp"; return 1; }
  rm -rf "$tmp"
}
