sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

version_reports() {
  local field
  read -ra field <<<"${2//[[:space:]]/ }"
  for field in ${field[@]+"${field[@]}"}; do
    if [ "$field" = "$1" ]; then return 0; fi
  done
  return 1
}

tool_has() {
  command -v "$1" >/dev/null 2>&1 || return 1
  local out
  out="$("$1" "${3:---version}" 2>&1)"
  version_reports "$2" "$out"
}

TOOLS_LIST="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/tools.list"

tools_rows() {
  grep -v -e '^[[:space:]]*#' -e '^[[:space:]]*$' "$TOOLS_LIST"
}

tool_row_version() {
  local kind="$1" version="$2" v=""
  case "$kind" in
    release|binary) v="$version" ;;
    custom) v="${!version:-}" ;;
    external) v="${!version:-}"; v="${v##*@}" ;;
  esac
  printf '%s' "$v"
}

tool_row_present() {
  local name="$1" kind="$2" asset="$3" ver="$4" check="$5" got
  [ "$check" = "-" ] && check=""
  if [ "$kind" = apt ]; then
    got="$(dpkg-query -W -f='${Status}' "$asset" 2>/dev/null)" || return 1
    case "$got" in *"install ok installed"*) return 0 ;; *) return 1 ;; esac
  fi
  [ -n "$ver" ] || { printf 'census: %s resolves no version\n' "$name" >&2; return 1; }
  if [ -n "$check" ]; then
    tool_has "$name" "$ver" "$check"
  else
    tool_has "$name" "$ver"
  fi
}

tools_census() {
  local name kind version tag repo asset binpath sx sa check
  while IFS='|' read -r name kind version tag repo asset binpath sx sa check; do
    tool_row_present "$name" "$kind" "$asset" "$(tool_row_version "$kind" "$version")" "$check" \
      || { printf 'census: %s is missing from the image\n' "$name" >&2; return 1; }
  done < <(tools_rows)
}

tools_install_custom() {
  local fn="install_$1"
  command -v "$fn" >/dev/null 2>&1 || { printf 'install: no %s for the %s row\n' "$fn" "$1" >&2; return 1; }
  "$fn"
}

tool_row_fetch() {
  local name="$1" kind="$2" version="$3" tag="$4" repo="$5" asset="$6" binpath="$7" sx="$8" sa="$9"
  case "$kind" in
    release) install_release "$name" "$version" "$tag" "$repo" "$asset" "$binpath" "$sx" "$sa" ;;
    binary) install_binary "$name" "$version" "$tag" "$repo" "$asset" "$sx" "$sa" ;;
    custom) tools_install_custom "$name" ;;
  esac
}

tool_row_install() {
  local name="$1" kind="$2" version="$3" tag="$4" repo="$5" asset="$6" binpath="$7" sx="$8" sa="$9" check="${10}" ver
  ver="$(tool_row_version "$kind" "$version")"
  tool_row_present "$name" "$kind" "$asset" "$ver" "$check" && return 0
  tool_row_fetch "$name" "$kind" "$version" "$tag" "$repo" "$asset" "$binpath" "$sx" "$sa" || return 1
  tool_row_present "$name" "$kind" "$asset" "$ver" "$check" || { printf 'install: %s did not install\n' "$name" >&2; return 1; }
}

tools_install_all() {
  local name kind version tag repo asset binpath sx sa check
  while IFS='|' read -r name kind version tag repo asset binpath sx sa check; do
    [ "$kind" = apt ] && continue
    tool_row_install "$name" "$kind" "$version" "$tag" "$repo" "$asset" "$binpath" "$sx" "$sa" "$check" || return 1
  done < <(tools_rows)
}

tools_host_checks() {
  local name kind version tag repo asset binpath sx sa check
  while IFS='|' read -r name kind version tag repo asset binpath sx sa check; do
    [ "$kind" = custom ] || continue
    [ "$check" = "-" ] && check=""
    check_pinned "$name" "$(tool_row_version custom "$version")" "$check"
  done < <(tools_rows)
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
