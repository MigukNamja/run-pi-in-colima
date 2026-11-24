RUN set -e; \
    case "$(uname -m)" in \
      x86_64) GL_ARCH=x64; GL_SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;; \
      aarch64|arm64) GL_ARCH=arm64; GL_SHA256=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;; \
      *) echo "unsupported architecture for the gitleaks install: $(uname -m)" >&2; exit 1 ;; \
    esac; \
    GL_VERSION=8.30.1; \
    GL_ASSET="gitleaks_${GL_VERSION}_linux_${GL_ARCH}.tar.gz"; \
    printf '%s\n' \
__GHFETCH_PRINTF_ARGS__
      > /usr/local/bin/ghfetch; \
    chmod 0755 /usr/local/bin/ghfetch; \
    /usr/local/bin/ghfetch gitleaks/gitleaks "v${GL_VERSION}" "$GL_ASSET" /tmp/gitleaks.tgz "$GL_SHA256"; \
    tar -xzf /tmp/gitleaks.tgz -C /tmp gitleaks; \
    install -m 0755 /tmp/gitleaks /usr/local/bin/gitleaks; \
    rm -f /tmp/gitleaks.tgz /tmp/gitleaks; \
    GL_ACTUAL="$(/usr/local/bin/gitleaks version 2>&1)"; \
    case "$GL_ACTUAL" in *"${GL_VERSION}"*) ;; *) echo "gitleaks version mismatch: expected ${GL_VERSION}, got ${GL_ACTUAL}" >&2; exit 1 ;; esac
