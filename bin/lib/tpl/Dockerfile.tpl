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
      '#!/bin/sh' \
      '# ts-trial - Tailscale control for the sandcastle sandbox (issue #219).' \
      '# The daemon runs UNPRIVILEGED in userspace networking mode: no /dev/net/tun,' \
      '# no root, no kernel TUN device. SOCKS5 and HTTP proxy both listen on' \
      '# localhost:1055 - point clients at them for tailnet access:' \
      '#   curl -x socks5h://127.0.0.1:1055 https://<peer>  (MagicDNS resolves)' \
      '#   HTTPS_PROXY=http://127.0.0.1:1055                (proxy-aware tools)' \
      '# There is no 100.x interface in the sandbox; from the HOST use your own' \
      '# machine-wide Tailscale (see README, Tailscale in the interactive sandbox).' \
      '# start is pidfile-guarded: a second ts-trial start never forks a second' \
      '# tailscaled - the entrypoint wrapper relies on this (issue #219, D4).' \
      'TS_DIR="${TS_DIR:-/home/agent/.tailscale}"' \
      'PIDF="$TS_DIR/tailscaled.pid"' \
      'SOCK="$TS_DIR/tailscaled.sock"' \
      'LOG="$TS_DIR/tailscaled.log"' \
      'UPLOG="$TS_DIR/up.log"' \
      '' \
      'alive() {' \
      '  [ -f "$PIDF" ] || return 1' \
      '  p="$(cat "$PIDF" 2>/dev/null)" || return 1' \
      '  kill -0 "$p" 2>/dev/null || return 1' \
      '  [ "$(cat "/proc/$p/comm" 2>/dev/null)" = "tailscaled" ] || return 1' \
      '  # A zombie is DEAD (#225): on a PID 1 that never reaps (the pre-#225 CMD' \
      '  # was sleep) a killed daemon lingers as a Z entry that kill -0 accepts -' \
      '  # every graceful wait burned its full loop (measured 5.2s vs 0.2s live)' \
      '  # and a start after a daemon crash false-positived "already running".' \
      '  # Cutting at the first ")" is safe: the comm check above pinned the name.' \
      '  [ "$(sed -n "s/^[^)]*) \\([A-Za-z]\\).*/\\1/p" "/proc/$p/stat" 2>/dev/null)" != "Z" ]' \
      '}' \
      '' \
      'wait_socket() {' \
      '  i=0' \
      '  while [ "$i" -lt 50 ]; do' \
      '    [ -S "$SOCK" ] && return 0' \
      '    i=$((i + 1)); sleep 0.2' \
      '  done' \
      '  return 1' \
      '}' \
      '' \
      'start() {' \
      '  if alive; then' \
      '    echo "tailscaled already running (pid $(cat "$PIDF"), socket $SOCK)"' \
      '    return 0' \
      '  fi' \
      '  mkdir -p "$TS_DIR" || return 1' \
      '  chmod 700 "$TS_DIR" 2>/dev/null || true' \
      '  rm -f "$PIDF"' \
      '  tailscaled --tun=userspace-networking \' \
      '    --socks5-server=localhost:1055 \' \
      '    --outbound-http-proxy-listen=localhost:1055 \' \
      '    --statedir="$TS_DIR" --socket="$SOCK" >>"$LOG" 2>&1 &' \
      '  echo $! > "$PIDF"' \
      '  if wait_socket; then' \
      '    echo "tailscaled up (pid $(cat "$PIDF"), socket $SOCK)"' \
      '    return 0' \
      '  fi' \
      '  echo "tailscaled failed to start - see $LOG" >&2' \
      '  return 1' \
      '}' \
      '' \
      'stop() {' \
      '  if alive; then' \
      '    kill "$(cat "$PIDF")" 2>/dev/null || true' \
      '    i=0' \
      '    while alive && [ "$i" -lt 25 ]; do' \
      '      i=$((i + 1)); sleep 0.2' \
      '    done' \
      '  fi' \
      '  rm -f "$PIDF" "$SOCK"' \
      '  echo "tailscaled stopped"' \
      '}' \
      '' \
      'status() {' \
      '  if ! alive; then' \
      '    echo "tailscaled: not running (no live pidfile at $PIDF)"' \
      '    return 1' \
      '  fi' \
      '  echo "tailscaled: running (pid $(cat "$PIDF"))"' \
      '  tailscale --socket "$SOCK" status || true' \
      '}' \
      '' \
      'socks() {' \
      '  echo "export HTTPS_PROXY=http://127.0.0.1:1055"' \
      '  echo "export HTTP_PROXY=http://127.0.0.1:1055"' \
      '  echo "export ALL_PROXY=socks5h://127.0.0.1:1055"' \
      '}' \
      '' \
      'teardown() {' \
      '  if alive || [ -S "$SOCK" ]; then' \
      '    tailscale --socket "$SOCK" logout >/dev/null 2>&1 || true' \
      '  fi' \
      '  stop' \
      '}' \
      '' \
      'case "${1:-}" in' \
      '  start) start ;;' \
      '  stop) stop ;;' \
      '  status) status ;;' \
      '  ip) exec tailscale --socket "$SOCK" ip -4 ;;' \
      '  socks) socks ;;' \
      '  teardown) teardown ;;' \
      '  *) echo "usage: ts-trial {start|stop|status|ip|socks|teardown}" >&2; exit 2 ;;' \
      'esac' \
      > /usr/local/bin/ts-trial; \
    chmod 0755 /usr/local/bin/ts-trial; \
    cd /tmp && rm -rf "$TS_TARBALL" "$TS_TARBALL.sha256" "${TS_TARBALL%.tgz}"

RUN printf '%s\n' \
      '#!/bin/sh' \
      '# sandcastle-hold.sh - the sandbox image CMD (issue #225, ADR-0013): PID 1' \
      '# that holds the container open and, on SIGTERM (docker stop), logs the' \
      '# tailnet node out BEFORE the container dies - immediate ephemeral-node' \
      '# removal instead of the ~30-60 min passive window. Best effort and' \
      '# time-bounded (D6): the 6s bound sits under docker stop (the runner' \
      '# passes no -t: 10s default grace, the backstop SIGKILL). A timeout or' \
      '# a missing ts-trial degrades to the passive window, never to a hung' \
      '# stop. Deaths no signal reaches (docker kill, OOM, VM poweroff) also' \
      '# ride the passive window.' \
      'term() {' \
      '  trap - TERM INT' \
      '  if command -v ts-trial >/dev/null 2>&1; then' \
      '    timeout 6 ts-trial teardown >/dev/null 2>&1 || true' \
      '  fi' \
      '  exit 0' \
      '}' \
      'trap term TERM INT' \
      '# The hold must be interruptible: wait returns the moment a trapped' \
      '# signal arrives, while a foreground sleep would defer the trap until' \
      '# it exits. As PID 1 this shell also reaps adopted orphans (e.g. a' \
      '# killed tailscaled), keeping the ts-trial pidfile guard honest (#225).' \
      'sleep infinity &' \
      'wait "$!"' \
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
      '#!/bin/sh' \
      '# pi-work - SSH-shell entry to pi with the TUI launcher environment (#220).' \
      '# Phase B: tmux live-attach - one shared session; detach does not kill the TUI.' \
      '# Dedicated -L socket (#223): servers on it are created only by pi-work,' \
      '# (after the unset), so a stray default-socket server can never' \
      '# shadow this session or defeat the key-rotation remedy:' \
      '#   tmux -L pi-work kill-session -t pi-work' \
      'if [ -r __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ ] && grep -Eq "\"apiKey\": *\"no key required\"" __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ 2>/dev/null; then' \
      '  unset __PROVIDER_KEY_NAMES__' \
      'elif [ -r __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ ] && grep -Eq "\\\"apiKey\\\": *\\\"\\\$" __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ 2>/dev/null; then' \
      '  :' \
      'else' \
      '  echo "pi-work: __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ is unreadable or neither proxy-shaped nor a variable-ref models file — cannot confirm the credential-proxy shape; provider-key names left as-is (re-provision or run bin/migrate-proxy-stage1.sh)" >&2' \
      'fi' \
      'export PI_CODING_AGENT_SESSION_DIR=__SEAM_WORKSPACE__/__SEAM_SESSIONS_REL__' \
      'export TERM="${TERM:-xterm-256color}"' \
      'cd __SEAM_WORKSPACE__ || exit 1' \
      'if [ -n "${TMUX:-}" ]; then' \
      '  exec pi "$@"' \
      'fi' \
      'exec tmux -L pi-work -u new-session -A -s pi-work pi "$@"' \
      > /usr/local/bin/pi-work; \
    chmod 0755 /usr/local/bin/pi-work


ARG AGENT_UID=1000
ARG AGENT_GID=1000

RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node

RUN npm install -g __PI_CLI_PKG__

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
    printf '%s\n' \
      '#!/bin/sh' \
      'set -eu' \
      '[ $# -ge 4 ] && [ $# -le 5 ] || {' \
      '  printf "usage: ghfetch <owner/repo> <tag> <asset> <dest> [sha256]\n" >&2' \
      '  exit 2' \
      '}' \
      'REPO="$1"; TAG="$2"; ASSET="$3"; DEST="$4"; WANT="${5:-}"' \
      'DIRECT="https://github.com/$REPO/releases/download/$TAG/$ASSET"' \
      'API_TAG="https://api.github.com/repos/$REPO/releases/tags/$TAG"' \
      'API_ASSET_URL=""' \
      'VIA=""' \
      'fail_fetch() {' \
      '  printf "ghfetch: FAILED to download %s (tag %s) - direct URL and API fallback both failed; nothing was installed\n" "$ASSET" "$TAG" >&2' \
      '  printf "ghfetch:   direct URL tried: %s\n" "$DIRECT" >&2' \
      '  printf "ghfetch:   api tag URL tried: %s\n" "$API_TAG" >&2' \
      '  if [ -n "$API_ASSET_URL" ]; then' \
      '    printf "ghfetch:   api asset URL tried: %s\n" "$API_ASSET_URL" >&2' \
      '  fi' \
      '  exit 1' \
      '}' \
      'fail_sha() {' \
      '  printf "ghfetch: sha256 mismatch for %s (tag %s) - the downloaded bytes do not match the pinned digest; refusing to install\n" "$ASSET" "$TAG" >&2' \
      '  exit 1' \
      '}' \
      'GOT=""' \
      'i=0' \
      'while :; do' \
      '  i=$((i + 1))' \
      '  if curl -fsSL -o "$DEST" "$DIRECT"; then' \
      '    GOT=1; VIA=direct' \
      '    break' \
      '  fi' \
      '  rm -f "$DEST"' \
      '  [ "$i" -lt 6 ] || break' \
      '  sleep 5' \
      'done' \
      'if [ -z "$GOT" ]; then' \
      '  API_ID="$(curl -fsSL "$API_TAG" | jq -r --arg name "$ASSET" ".assets[] | select(.name == \$name) | .id" | head -n 1)" || API_ID=""' \
      '  if [ -n "$API_ID" ] && [ "$API_ID" != "null" ]; then' \
      '    API_ASSET_URL="https://api.github.com/repos/$REPO/releases/assets/$API_ID"' \
      '    if curl -fsSL -H "Accept: application/octet-stream" -o "$DEST" "$API_ASSET_URL"; then' \
      '      GOT=1; VIA=api' \
      '    else' \
      '      rm -f "$DEST"' \
      '    fi' \
      '  fi' \
      'fi' \
      '[ -n "$GOT" ] || fail_fetch' \
      'if [ -n "$WANT" ]; then' \
      '  if ! printf "%s  %s\n" "$WANT" "$DEST" | sha256sum -c -; then' \
      '    rm -f "$DEST"' \
      '    fail_sha' \
      '  fi' \
      'fi' \
      'printf "ghfetch: %s (tag %s) fetched via %s\n" "$ASSET" "$TAG" "$VIA"' \
      > "$STAGE/ghfetch.sh"; \
    chmod 0755 "$STAGE/ghfetch.sh"; \
    case "$ARCH" in \
      x86_64) FD_SHA256=761c72dc8e120d85b22292063be8a796e2eeb20eb3e4f38b8fa2343ccf3514a7 ;; \
      aarch64) FD_SHA256=d76c4317f7d5dba69f8a2a15856c90c777e7f0dd4e85f0de8c76de6992c374d4 ;; \
    esac; \
    [ -n "$FD_SHA256" ] || { echo "no pinned fd sha256 for arch: $ARCH" >&2; exit 1; }; \
    "$STAGE/ghfetch.sh" sharkdp/fd v10.5.0 "fd-v10.5.0-$ARCH-unknown-linux-musl.tar.gz" "$STAGE/fd-v10.5.0-$ARCH-unknown-linux-musl.tar.gz" "$FD_SHA256"; \
    tar xz -C "$STAGE" -f "$STAGE/fd-v10.5.0-$ARCH-unknown-linux-musl.tar.gz"; \
    install -m 0755 "$STAGE/fd-v10.5.0-$ARCH-unknown-linux-musl/fd" "$BIN/fd"; \
    "$STAGE/ghfetch.sh" BurntSushi/ripgrep 15.2.0 "ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz" "$STAGE/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz"; \
    "$STAGE/ghfetch.sh" BurntSushi/ripgrep 15.2.0 "ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz.sha256" "$STAGE/rg.sha256"; \
    ( cd "$STAGE" && sha256sum -c rg.sha256 ); \
    tar xz -C "$STAGE" -f "$STAGE/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz"; \
    install -m 0755 "$STAGE/ripgrep-15.2.0-$ARCH-unknown-linux-musl/rg" "$BIN/rg"; \
    "$STAGE/ghfetch.sh" astral-sh/uv 0.13.1 "uv-$ARCH-unknown-linux-musl.tar.gz" "$STAGE/uv-$ARCH-unknown-linux-musl.tar.gz"; \
    "$STAGE/ghfetch.sh" astral-sh/uv 0.13.1 "uv-$ARCH-unknown-linux-musl.tar.gz.sha256" "$STAGE/uv.sha256"; \
    ( cd "$STAGE" && sha256sum -c uv.sha256 ); \
    tar xz -C "$STAGE" -f "$STAGE/uv-$ARCH-unknown-linux-musl.tar.gz"; \
    install -m 0755 "$STAGE/uv-$ARCH-unknown-linux-musl/uv" "$BIN/uv"; \
    ln -sf uv "$BIN/uvx"; \
    rm -rf "$STAGE"/fd-v10.5.0-* "$STAGE"/ripgrep-15.2.0-* "$STAGE"/uv-*-unknown-linux-musl "$STAGE/rg.sha256" "$STAGE/uv.sha256" "$STAGE/ghfetch.sh"
USER root
RUN ln -sf /home/agent/.pi/agent/bin/fd /usr/local/bin/fd \
 && ln -sf /home/agent/.pi/agent/bin/rg /usr/local/bin/rg \
 && ln -sf /home/agent/.pi/agent/bin/uv /usr/local/bin/uv \
 && ln -sf /home/agent/.pi/agent/bin/uvx /usr/local/bin/uvx
USER ${AGENT_UID}:${AGENT_GID}

WORKDIR /home/agent

ENTRYPOINT ["/usr/local/bin/sandcastle-entrypoint.sh"]
CMD ["/usr/local/bin/sandcastle-hold.sh"]
