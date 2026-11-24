FROM node:22-bookworm

RUN apt-get update && apt-get install -y \
  git \
  curl \
  jq \
  && rm -rf /var/lib/apt/lists/*

RUN printf '%s\n' \
__GITCRED_PRINTF_ARGS__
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

__GITLEAKS_RUN__

ARG RW_VERSION=__RW_VERSION__

RUN set -e; \
    case "$(uname -m)" in \
      x86_64|aarch64|arm64) ;; \
      *) echo "unsupported architecture for the repowise install: $(uname -m)" >&2; exit 1 ;; \
    esac; \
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
RUN command -v repowise >/dev/null \
  || { echo "image tool census broken: repowise must resolve on PATH" >&2; exit 1; }

RUN set -e; \
    case "$(uname -m)" in \
      x86_64) TS_ARCH=amd64 ;; \
      aarch64|arm64) TS_ARCH=arm64 ;; \
      *) echo "unsupported architecture for Tailscale: $(uname -m)" >&2; exit 1 ;; \
    esac; \
    TS_TARBALL="$(curl -fsSL "https://pkgs.tailscale.com/stable/?mode=json" | jq -r ".Tarballs.$TS_ARCH")"; \
    [ -n "$TS_TARBALL" ] || { echo "could not resolve the stable Tailscale tarball for $TS_ARCH" >&2; exit 1; }; \
    echo "==> Tailscale ${TS_TARBALL} (latest stable, sha256-verified)"; \
    curl -fsSL -o "/tmp/$TS_TARBALL" "https://pkgs.tailscale.com/stable/$TS_TARBALL"; \
    curl -fsSL -o "/tmp/$TS_TARBALL.sha256" "https://pkgs.tailscale.com/stable/$TS_TARBALL.sha256"; \
    cd /tmp && printf "%s  %s\n" "$(cat "$TS_TARBALL.sha256")" "$TS_TARBALL" | sha256sum -c -; \
    tar xzf "/tmp/$TS_TARBALL"; \
    install -m 0755 "${TS_TARBALL%.tgz}/tailscale" "${TS_TARBALL%.tgz}/tailscaled" /usr/local/bin/; \
    printf "%s\n" \
__TSTRIAL_PRINTF_ARGS__
      > /usr/local/bin/ts-trial; \
    chmod 0755 /usr/local/bin/ts-trial; \
    cd /tmp && rm -rf "$TS_TARBALL" "$TS_TARBALL.sha256" "${TS_TARBALL%.tgz}"

RUN printf '%s\n' \
__HOLD_PRINTF_ARGS__
      > /usr/local/bin/sandcastle-hold.sh; \
    chmod 0755 /usr/local/bin/sandcastle-hold.sh

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       build-essential libevent-dev libevent-core-2.1-7 libncurses-dev pkg-config byacc \
  && TMUX_VER=3.8 \
  && TMUX_SHA256=e79c699c7e949dccd0a4a125e17b8d1261e311b16979dbc8eb34542f3966d82e \
  && curl -fsSL -o "/tmp/tmux-$TMUX_VER.tar.gz" \
       "https://github.com/tmux/tmux/releases/download/$TMUX_VER/tmux-$TMUX_VER.tar.gz" \
  && printf "%s  /tmp/tmux-%s.tar.gz\n" "$TMUX_SHA256" "$TMUX_VER" | sha256sum -c - \
  && tar -xzf "/tmp/tmux-$TMUX_VER.tar.gz" -C /tmp \
  && cd "/tmp/tmux-$TMUX_VER" \
  && ./configure --prefix=/usr/local \
  && make -j"$(nproc)" \
  && make install \
  && tmux -V \
  && cd /tmp \
  && rm -rf "/tmp/tmux-$TMUX_VER" "/tmp/tmux-$TMUX_VER.tar.gz" \
  && apt-get purge -y --auto-remove build-essential libevent-dev libncurses-dev pkg-config byacc \
  && rm -rf /var/lib/apt/lists/*

RUN tmux -V | grep -qx "tmux 3.8" \
  && ! ldd "$(command -v tmux)" | grep -q "not found" \
  && git --version \
  && node --version

RUN printf '%s\n' \
__PIWORK_PRINTF_ARGS__
      > /usr/local/bin/pi-work; \
    chmod 0755 /usr/local/bin/pi-work


ARG AGENT_UID=1000
ARG AGENT_GID=1000

RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node

RUN npm install -g __PI_CLI_PKG__

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       unzip fonts-liberation libnspr4 libnss3 libatk1.0-0 libdbus-1-3 libxcomposite1 libxdamage1 \
       libxfixes3 libxrandr2 libgbm1 libxkbcommon0 libasound2 libatspi2.0-0 libxi6 \
  && rm -rf /var/lib/apt/lists/*

ENV PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers

RUN set -e; \
    PW_VERSION=1.65.1; PW_REV=1255; CHROME_VERSION=159.0.8154.6; \
    case "$(uname -m)" in \
      x86_64) PW_PLAT=linux64; PW_SHA256=77a6442fd3c8acd3bef9e1067fc26f5ef464277d22f0e8cb58dc3e4077a3e458 ;; \
      aarch64|arm64) PW_PLAT=linux-arm64; PW_SHA256=e1262e9f4f244c441dcb54aa0e9abe4cf7b266ab02dc666fd975bd55aba9b3dc ;; \
      *) echo "unsupported architecture for the playwright install: $(uname -m)" >&2; exit 1 ;; \
    esac; \
    PW_SHELL="$PLAYWRIGHT_BROWSERS_PATH/chromium_headless_shell-${PW_REV}"; \
    curl -fsSL -o /tmp/pw-shell.zip "https://cdn.playwright.dev/builds/cft/${CHROME_VERSION}/${PW_PLAT}/chrome-headless-shell-${PW_PLAT}.zip"; \
    printf '%s  %s\n' "$PW_SHA256" /tmp/pw-shell.zip | sha256sum -c -; \
    mkdir -p "$PW_SHELL"; \
    unzip -q /tmp/pw-shell.zip -d "$PW_SHELL"; \
    touch "$PW_SHELL/INSTALLATION_COMPLETE"; \
    rm -f /tmp/pw-shell.zip; \
    mkdir -p /tmp/pw-npm; \
    cd /tmp/pw-npm; \
    npm_config_cache=/tmp/npm-cache-pw npm install -g --prefix /tmp/pw-npm --no-audit --no-fund --ignore-scripts --loglevel=error "playwright@${PW_VERSION}"; \
    mkdir -p /home/agent/node_modules; \
    cp -a /tmp/pw-npm/lib/node_modules/playwright /tmp/pw-npm/lib/node_modules/playwright-core /home/agent/node_modules/; \
    chown -R "$AGENT_UID:$AGENT_GID" /home/agent/node_modules/playwright /home/agent/node_modules/playwright-core; \
    cd /; rm -rf /tmp/pw-npm /tmp/npm-cache-pw
RUN cd /home/agent \
  && node --input-type=module -e "const { chromium } = await import('playwright'); const b = await chromium.launch(); const p = await b.newPage(); await p.goto('data:text/html,<h1>census</h1>'); const s = await p.screenshot(); await b.close(); if (s.length < 1000) process.exit(1)" \
  || { echo "image tool census broken: playwright must import from /home/agent/node_modules and launch its pinned chromium" >&2; exit 1; }

COPY pipatch.mjs /tmp/pipatch.mjs
RUN ROOT="$(npm root -g)/@earendil-works/pi-coding-agent" \
 && node /tmp/pipatch.mjs apply --root "$ROOT" \
 && node /tmp/pipatch.mjs verify --root "$ROOT" \
 && rm -f /tmp/pipatch.mjs

RUN mkdir -p /home/agent/.pi/agent __SEAM_CONFIG_STAGE__
COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh
RUN chmod 0755 /usr/local/bin/sandcastle-entrypoint.sh \
 && chown -R "$AGENT_UID:$AGENT_GID" /home/agent/.pi __SEAM_CONFIG_STAGE__

USER ${AGENT_UID}:${AGENT_GID}
RUN mkdir -p /home/agent/.pi/agent
COPY --chown=${AGENT_UID}:${AGENT_GID} .pi/extensions/ /home/agent/.pi/agent/extensions/
COPY --chown=${AGENT_UID}:${AGENT_GID} .pi/agent/ /home/agent/.pi/agent/
RUN cd /home/agent && for p in __NPM_EXTENSIONS__ ; do pi install "npm:$p" --no-approve || exit 1; done
RUN set -e; \
    case "$(uname -m)" in \
      x86_64) ARCH=x86_64 ;; \
      aarch64|arm64) ARCH=aarch64 ;; \
      *) echo "unsupported arch: $(uname -m)" >&2; exit 1 ;; \
    esac; \
    BIN=/home/agent/.pi/agent/bin; STAGE=/tmp; mkdir -p "$BIN"; \
    case "$ARCH" in \
      x86_64) FD_SHA256=761c72dc8e120d85b22292063be8a796e2eeb20eb3e4f38b8fa2343ccf3514a7 ;; \
      aarch64) FD_SHA256=d76c4317f7d5dba69f8a2a15856c90c777e7f0dd4e85f0de8c76de6992c374d4 ;; \
    esac; \
    [ -n "$FD_SHA256" ] || { echo "no pinned fd sha256 for arch: $ARCH" >&2; exit 1; }; \
    /usr/local/bin/ghfetch sharkdp/fd v10.5.0 "fd-v10.5.0-$ARCH-unknown-linux-musl.tar.gz" "$STAGE/fd-v10.5.0-$ARCH-unknown-linux-musl.tar.gz" "$FD_SHA256"; \
    tar xz -C "$STAGE" -f "$STAGE/fd-v10.5.0-$ARCH-unknown-linux-musl.tar.gz"; \
    install -m 0755 "$STAGE/fd-v10.5.0-$ARCH-unknown-linux-musl/fd" "$BIN/fd"; \
    /usr/local/bin/ghfetch BurntSushi/ripgrep 15.2.0 "ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz" "$STAGE/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz"; \
    /usr/local/bin/ghfetch BurntSushi/ripgrep 15.2.0 "ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz.sha256" "$STAGE/rg.sha256"; \
    ( cd "$STAGE" && sha256sum -c rg.sha256 ); \
    tar xz -C "$STAGE" -f "$STAGE/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz"; \
    install -m 0755 "$STAGE/ripgrep-15.2.0-$ARCH-unknown-linux-musl/rg" "$BIN/rg"; \
    /usr/local/bin/ghfetch astral-sh/uv 0.13.1 "uv-$ARCH-unknown-linux-musl.tar.gz" "$STAGE/uv-$ARCH-unknown-linux-musl.tar.gz"; \
    /usr/local/bin/ghfetch astral-sh/uv 0.13.1 "uv-$ARCH-unknown-linux-musl.tar.gz.sha256" "$STAGE/uv.sha256"; \
    ( cd "$STAGE" && sha256sum -c uv.sha256 ); \
    tar xz -C "$STAGE" -f "$STAGE/uv-$ARCH-unknown-linux-musl.tar.gz"; \
    install -m 0755 "$STAGE/uv-$ARCH-unknown-linux-musl/uv" "$BIN/uv"; \
    ln -sf uv "$BIN/uvx"; \
    rm -rf "$STAGE"/fd-v10.5.0-* "$STAGE"/ripgrep-15.2.0-* "$STAGE"/uv-*-unknown-linux-musl "$STAGE/rg.sha256" "$STAGE/uv.sha256"
USER root
RUN rm -f /usr/local/bin/ghfetch \
 && ln -sf /home/agent/.pi/agent/bin/fd /usr/local/bin/fd \
 && ln -sf /home/agent/.pi/agent/bin/rg /usr/local/bin/rg \
 && ln -sf /home/agent/.pi/agent/bin/uv /usr/local/bin/uv \
 && ln -sf /home/agent/.pi/agent/bin/uvx /usr/local/bin/uvx
USER ${AGENT_UID}:${AGENT_GID}

WORKDIR /home/agent

ENTRYPOINT ["/usr/local/bin/sandcastle-entrypoint.sh"]
CMD ["/usr/local/bin/sandcastle-hold.sh"]
