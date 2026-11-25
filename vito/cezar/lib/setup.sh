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
  if si_curl linux "cezar install: gitleaks" -fsSL -o "$tmp/gl.tgz" "$url" && [ "$(sha256_of "$tmp/gl.tgz")" = "$GL_SHA" ]; then
    tar -xzf "$tmp/gl.tgz" -C "$tmp" gitleaks
    mkdir -p "$bindir"
    install -m 0755 "$tmp/gitleaks" "$bindir/gitleaks"
  else
    printf '%s\n' "install: gitleaks download or sha256 check failed ($url)" >&2
  fi
  rm -rf "$tmp"
}

install_repowise() {
  local pin
  pin="$(repowise_pin)" || return 0
  tool_has repowise "$pin" && return 0
  if command -v uv >/dev/null 2>&1; then
    uv tool install "repowise==$pin" || printf '%s\n' "install: uv tool install repowise==$pin failed" >&2
  elif command -v pipx >/dev/null 2>&1; then
    pipx install "repowise==$pin" || printf '%s\n' "install: pipx install repowise==$pin failed" >&2
  else
    printf '%s\n' "install: $(repowise_install_hint); neither uv nor pipx is on PATH" >&2
  fi
}

install_libs() {
  local want have
  want="$(sha256_of "$TARGET/package-lock.json")"
  have="$(cat "$TARGET/node_modules/.cezar-install-stamp" 2>/dev/null || true)"
  if [ -f "$TARGET/node_modules/.package-lock.json" ] && [ "$want" = "$have" ]; then
    return 0
  fi
  (cd "$TARGET" && bash "$VITO_ROOT/bin/lib/safeinstall.sh" host ci --no-audit --no-fund) || { printf '%s\n' "install: the library install failed" >&2; return 0; }
  printf '%s\n' "$want" > "$TARGET/node_modules/.cezar-install-stamp"
}

workflow_dest() {
  printf '%s\n' "$TARGET/.ai/cezar/workflows/afk-ticket.yaml"
}

install_workflow() {
  mkdir -p "$(dirname "$(workflow_dest)")"
  cmp -s "$HERE/afk-ticket.yaml" "$(workflow_dest)" || cp "$HERE/afk-ticket.yaml" "$(workflow_dest)"
}

check_workflow() {
  if cmp -s "$HERE/afk-ticket.yaml" "$(workflow_dest)"; then
    rep ok workflow ".ai/cezar/workflows/afk-ticket.yaml"
  else
    rep missing workflow ".ai/cezar/workflows/afk-ticket.yaml absent or differs from vito/cezar/afk-ticket.yaml"
  fi
}
