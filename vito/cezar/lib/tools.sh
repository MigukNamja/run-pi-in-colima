sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

tool_has() {
  command -v "$1" >/dev/null 2>&1 || return 1
  case "$("$1" "${3:---version}" 2>&1)" in *"$2"*) return 0 ;; esac
  return 1
}

gitleaks_asset() {
  case "$(uname -s)/$(uname -m)" in
    Linux/x86_64) GL_ARCH=x64; GL_SHA="$GITLEAKS_SHA256_X64" ;;
    Linux/aarch64|Linux/arm64) GL_ARCH=arm64; GL_SHA="$GITLEAKS_SHA256_ARM64" ;;
    *) return 1 ;;
  esac
}

install_gitleaks() {
  local tmp url bindir="${CEZAR_BIN_DIR:-$HOME/.local/bin}"
  tool_has gitleaks "$GITLEAKS_VERSION" version && return 0
  gitleaks_asset || { printf '%s\n' "install: no gitleaks build for $(uname -sm)" >&2; return 0; }
  url="https://github.com/gitleaks/gitleaks/releases/download/v$GITLEAKS_VERSION/gitleaks_${GITLEAKS_VERSION}_linux_${GL_ARCH}.tar.gz"
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/cezar-install.XXXXXX")"
  if curl -fsSL -o "$tmp/gl.tgz" "$url" && [ "$(sha256_of "$tmp/gl.tgz")" = "$GL_SHA" ]; then
    tar -xzf "$tmp/gl.tgz" -C "$tmp" gitleaks
    mkdir -p "$bindir"
    install -m 0755 "$tmp/gitleaks" "$bindir/gitleaks"
  else
    printf '%s\n' "install: gitleaks download or sha256 check failed ($url)" >&2
  fi
  rm -rf "$tmp"
}

install_repowise() {
  local venv="${REPOWISE_VENV:-/opt/repowise}" bindir="${CEZAR_BIN_DIR:-$HOME/.local/bin}" hdr
  [ -n "${RW_VERSION:-}" ] || { printf '%s\n' "install: RW_VERSION is not set" >&2; return 1; }
  tool_has repowise "$RW_VERSION" && return 0
  hdr="$(mktemp -d "${TMPDIR:-/tmp}/cezar-headers.XXXXXX")"
  mkdir -p "$hdr/tree_sitter"
  curl -fsSL -o "$hdr/tree_sitter/parser.h" https://raw.githubusercontent.com/tree-sitter/tree-sitter/v0.24.7/lib/src/parser.h
  [ "$(sha256_of "$hdr/tree_sitter/parser.h")" = a1f6ef161fbaf48a0e10fca90ef5290a062462b307b3898aa562993853b9f80a ] \
    || { printf '%s\n' "install: tree-sitter parser.h sha256 check failed" >&2; rm -rf "$hdr"; return 1; }
  python3 -m venv "$venv"
  CPATH="$hdr" "$venv/bin/pip" install --quiet --no-cache-dir --disable-pip-version-check "repowise==$RW_VERSION" \
    || { printf '%s\n' "install: pip install repowise==$RW_VERSION failed" >&2; rm -rf "$hdr"; return 1; }
  rm -rf "$hdr"
  mkdir -p "$bindir"
  ln -sf "$venv/bin/repowise" "$bindir/repowise"
}
