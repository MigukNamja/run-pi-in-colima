FROM node:22-bookworm

RUN apt-get update && apt-get install -y \
  git \
  curl \
  jq \
  && rm -rf /var/lib/apt/lists/*

RUN printf '%s\n' \
      '#!/bin/sh' \
      '# git-credential-sandcastle — the sandbox git credential (ADR-0012).' \
      '# Answers `git credential fill` ONLY for github.com, ONLY when' \
      '# GH_TOKEN is set: the fine-grained PAT is a github.com credential,' \
      '# and a helper that answers every host would hand it to any remote' \
      '# a run points at. Empty output = git fails the request' \
      '# (GIT_TERMINAL_PROMPT=0 below keeps that a fast failure, never an' \
      '# interactive hang inside a non-interactive container).' \
      'case "$1" in' \
      '  get|fill|"") ;;' \
      '  *) exit 0 ;;' \
      'esac' \
      '[ -n "$GH_TOKEN" ] || exit 0' \
      'host="$(sed -n "s/^host=//p" | head -n 1)"' \
      '[ "$host" = github.com ] || exit 0' \
      'printf "username=x-access-token\npassword=%s\n" "$GH_TOKEN"' \
      > /usr/local/bin/git-credential-sandcastle \
    && chmod 0755 /usr/local/bin/git-credential-sandcastle \
    && git config --system credential.helper sandcastle \
    && git config --system --add url."https://github.com/".insteadOf "git@github.com:" \
    && git config --system --add url."https://github.com/".insteadOf "git@github.com/" \
    && git config --system --add url."https://github.com/".insteadOf "ssh://git@github.com/" \
    && git config --system --add url."https://github.com/".insteadOf "ssh://git@github.com:22/"
ENV GIT_TERMINAL_PROMPT=0

RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
  | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
  && apt-get update && apt-get install -y gh \
  && rm -rf /var/lib/apt/lists/*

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
    rm -f /tmp/gitleaks.tgz /tmp/gitleaks /usr/local/bin/ghfetch; \
    GL_ACTUAL="$(/usr/local/bin/gitleaks version 2>&1)"; \
    case "$GL_ACTUAL" in *"${GL_VERSION}"*) ;; *) echo "gitleaks version mismatch: expected ${GL_VERSION}, got ${GL_ACTUAL}" >&2; exit 1 ;; esac

RUN set -e; \
    case "$(uname -m)" in \
      x86_64|aarch64|arm64) ;; \
      *) echo "unsupported architecture for the repowise install: $(uname -m)" >&2; exit 1 ;; \
    esac; \
    RW_VERSION=0.60.1; \
    apt-get update && apt-get install -y python3-dev python3-venv gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*; \
    mkdir -p /opt/tree-sitter-headers/tree_sitter; \
    curl -fsSL -o /opt/tree-sitter-headers/tree_sitter/parser.h \
      https://raw.githubusercontent.com/tree-sitter/tree-sitter/v0.24.7/lib/src/parser.h; \
    printf '%s  %s\n' a1f6ef161fbaf48a0e10fca90ef5290a062462b307b3898aa562993853b9f80a \
      /opt/tree-sitter-headers/tree_sitter/parser.h | sha256sum -c -; \
    python3 -m venv /opt/repowise; \
    CPATH=/opt/tree-sitter-headers /opt/repowise/bin/pip install --quiet --no-cache-dir --disable-pip-version-check "repowise==${RW_VERSION}"; \
    rm -rf /opt/tree-sitter-headers; \
    ln -s /opt/repowise/bin/repowise /usr/local/bin/repowise; \
    RW_ACTUAL="$(repowise --version 2>&1)"; \
    case "$RW_ACTUAL" in *"version ${RW_VERSION}"*) ;; *) echo "repowise version mismatch: expected ${RW_VERSION}, got ${RW_ACTUAL}" >&2; exit 1 ;; esac

RUN set -e; \
    case "$(uname -m)" in \
      x86_64) AL_ARCH=amd64; AL_SHA256=023070a287cd8cccd71515fedc843f1985bf96c436b7effaecce67290e7e0757 ;; \
      aarch64|arm64) AL_ARCH=arm64; AL_SHA256=401942f9c24ed71e4fe71b76c7d638f66d8633575c4016efd2977ce7c28317d0 ;; \
      *) echo "unsupported architecture for the actionlint install: $(uname -m)" >&2; exit 1 ;; \
    esac; \
    AL_VERSION=1.7.7; \
    AL_ASSET="actionlint_${AL_VERSION}_linux_${AL_ARCH}.tar.gz"; \
    curl -fsSL -o /tmp/actionlint.tgz \
      "https://github.com/rhysd/actionlint/releases/download/v${AL_VERSION}/${AL_ASSET}"; \
    printf '%s  %s\n' "$AL_SHA256" /tmp/actionlint.tgz | sha256sum -c -; \
    tar -xzf /tmp/actionlint.tgz -C /tmp actionlint; \
    install -m 0755 /tmp/actionlint /usr/local/bin/actionlint; \
    rm -f /tmp/actionlint.tgz /tmp/actionlint; \
    AL_ACTUAL="$(actionlint --version 2>&1)"; \
    case "$AL_ACTUAL" in *"${AL_VERSION}"*) ;; *) echo "actionlint version mismatch: expected ${AL_VERSION}, got ${AL_ACTUAL}" >&2; exit 1 ;; esac

RUN command -v gitleaks actionlint repowise >/dev/null \
  || { echo "image tool census broken: gitleaks, actionlint and repowise must all resolve on PATH" >&2; exit 1; }

ARG AGENT_UID=1000
ARG AGENT_GID=1000

RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node

RUN npm install -g __PI_CLI_PKG__

COPY vito/front-end/package.json vito/front-end/package-lock.json /tmp/fe-bake/
RUN set -e; \
    cd /tmp/fe-bake; \
    FE_LOCK_SHA="$(sha256sum package-lock.json | awk '{print $1}')"; \
    npm_config_cache=/tmp/npm-cache-fe npm ci --no-audit --no-fund --loglevel=error; \
    mv node_modules /home/agent/node_modules; \
    printf '%s\n' "$FE_LOCK_SHA" > /home/agent/node_modules/.vito-front-end-lockfile-sha256; \
    chown -R "$AGENT_UID:$AGENT_GID" /home/agent/node_modules; \
    cd /; rm -rf /tmp/fe-bake /tmp/npm-cache-fe

RUN mkdir -p /home/agent/.pi/agent __SEAM_CONFIG_STAGE__
COPY .sandcastle/entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh
RUN chmod 0755 /usr/local/bin/sandcastle-entrypoint.sh \
 && chown -R "$AGENT_UID:$AGENT_GID" /home/agent/.pi __SEAM_CONFIG_STAGE__
USER ${AGENT_UID}:${AGENT_GID}

WORKDIR /home/agent

ENTRYPOINT ["/usr/local/bin/sandcastle-entrypoint.sh"]
CMD ["sleep", "infinity"]
