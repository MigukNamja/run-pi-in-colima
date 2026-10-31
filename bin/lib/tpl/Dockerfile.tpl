FROM node:22-bookworm

# Install system dependencies
RUN apt-get update && apt-get install -y \
  git \
  curl \
  jq \
  && rm -rf /var/lib/apt/lists/*

# The sandbox's ONE git credential (ADR-0012): the repo-scoped fine-grained
# PAT (GH_TOKEN, injected from .sandcastle/.env by the runner) over HTTPS —
# no SSH key ships in the sandbox. The helper is installed CREDENTIAL-FREE:
# it reads GH_TOKEN from the environment at git-invocation time, and answers
# ONLY for github.com (a helper that answered every host would hand the
# token to any remote a run points at). The SSH→HTTPS URL rewrites keep an
# inherited SSH-shaped origin working — the credential is the PAT, so the
# transport must be HTTPS; insteadOf applies to fetch, push AND submodule
# URLs, but the stored origin still reads SSH after the rewrite.
# This RUN must stay BEFORE the USER switch (it writes /etc/gitconfig) and
# AFTER the apt layer above (it runs git). Editing the helper lines below
# means re-blessing the Dockerfile goldens and the pimirror stamp.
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
# A missing or under-scoped PAT must fail the request, not prompt a terminal
# that no one can answer inside a non-interactive container.
ENV GIT_TERMINAL_PROMPT=0

# Install GitHub CLI — the exact stock sandcastle recipe (GITHUB_CLI_TOOLS in
# @ai-hero/sandcastle dist/main.js), baked so gh releases ride an image rebuild
# instead of a runtime download (spec §3).
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
  | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
  && apt-get update && apt-get install -y gh \
  && rm -rf /var/lib/apt/lists/*

# Tailscale (issue #219): the interactive sandbox reaches tailnet peers
# through tailscaled's USERSPACE networking — no /dev/net/tun, no NET_ADMIN,
# no root: the daemon runs unprivileged as the agent user (the sandbox has
# none of the privileges kernel-mode Tailscale needs, and never gets them).
# The official static binaries float to the current stable release at build
# time and are sha256-verified against pkgs.tailscale.com's published sidecar
# (the sidecar is a bare hash — the check supplies the filename). ts-trial
# (written below) is the in-container control script:
# start/stop/status/ip/socks/teardown, pidfile-guarded so the entrypoint
# wrapper's start (issue #219, D4) can never fork a second daemon.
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

# sandcastle-hold.sh (issue #225, ADR-0013): the image CMD - PID 1 that holds
# the container open and, on SIGTERM (docker stop), logs the tailnet node out
# BEFORE the container dies - immediate ephemeral-node removal instead of the
# coordination server's ~30-60 min passive window. Best effort and
# time-bounded (D6: tailnet trouble must never slow the sandbox): the 6s
# bound sits under the runner's bare docker stop (no -t => 10s grace, the
# backstop SIGKILL), and a timeout or a missing ts-trial degrades to the
# passive window, never to a hung stop. Deaths no signal reaches (docker
# kill, OOM, VM poweroff) still ride the passive window - accepted residual.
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

# tmux (#220 phase B): the pi-work live-attach backend. One shared tmux
# session carries the SSH TUI: a second login lands on the same live screen,
# and a closed terminal detaches instead of killing the running TUI.
# Built from source (#241): Debian bookworm pins tmux 3.3a, which neither
# relays nor answers pane OSC 10/11/4 colour queries (measured, #240) — pi's
# query-derived `system` theme always times out inside the wrap, forcing the
# --use-theme dark pin in tui.mts. tmux 3.8 queries the attached client's
# terminal upstream at attach and answers pane queries from the cached reply
# (forged-terminal probe, #241: forged rgb echoed back to the pane; 3.3a
# control stayed silent), so pi's auto theme works end to end again.
# Pinned upstream tarball, checksum-verified (the tailscale layer's pattern);
# installs to /usr/local so PATH resolves it ahead of the distro binary.
# Build deps are build-time only; byacc satisfies configure's yacc check
# (Debian bookworm's bison does not ship a /usr/bin/yacc). libevent-core is
# named EXPLICITLY (manual → survives the purge's --auto-remove): it is the
# runtime lib the binary links (libevent_core-2.1.so.7) and otherwise only
# arrives as an auto-installed libevent-dev dependency that the purge would
# strip — "image builds, tmux dies at exec" (#241 review). Adds ~1-2 min to
# image builds; the apt tmux package is gone — /usr/local/bin/tmux is the
# one tmux.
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

# Build-time assertion (#241 review): a purge that strips a runtime lib
# (libevent-core, libtinfo, libc) must fail the BUILD, not the human's
# relaunch. tmux must report 3.8, link cleanly, and the base toolchain the
# purge could over-reach into must still answer.
RUN tmux -V | grep -qx "tmux 3.8" \
  && ! ldd "$(command -v tmux)" | grep -q "not found" \
  && git --version \
  && node --version

# pi-work (issue #220): SSH-spawned shells (phone via Tailscale SSH) never see
# the container-level provider keys - tailscaled sanitizes SSH-session env - so
# a bare `pi` there shows only the keyless provider. This wrapper sources the
# repo's .sandcastle/.env (the framework's canonical key source: keys arrive
# only from the file, never from a host env), exports the shared session dir,
# and cds to the workspace. No model baked: repos differ; pick via /model.
# Phase B: tmux live-attach - attach-or-create on ONE shared session, so a
# second SSH login (phone + desktop) lands on the same live screen and a
# closed terminal detaches instead of killing the running TUI. Args (pi-work
# -r etc.) apply only at session CREATE; on attach the running TUI wins. The
# tmux server inherits the wrapper's env at session creation and exits with
# the last session, so a fresh pi-work always re-sources .env - EXCEPT while
# a session lives: after a provider-key rotation run
#   tmux -L pi-work kill-session -t pi-work
# so the next pi-work re-sources. The dedicated -L socket (issue #223) is
# what keeps that remedy honest: a server can exist on it only if pi-work
# itself created one (after sourcing .env), so a stray default-socket server
# from someone's own bare `tmux` use can never silently hand the new session
# ITS env - the keyless-provider symptom with keys demonstrably present in
# .env - and the kill-session remedy can never no-op behind other sessions
# keeping that server alive. Inside tmux the wrapper execs pi directly
# (nesting guard); the guard does not stop a stray second pi typed in another
# pane - that one is on the user.
RUN printf '%s\n' \
      '#!/bin/sh' \
      '# pi-work - SSH-shell entry to pi with the TUI launcher environment (#220).' \
      '# Phase B: tmux live-attach - one shared session; detach does not kill the TUI.' \
      '# Dedicated -L socket (#223): servers on it are created only by pi-work' \
      '# (after the .env source), so a stray default-socket server can never' \
      '# shadow this session or defeat the key-rotation remedy:' \
      '#   tmux -L pi-work kill-session -t pi-work' \
      '[ -f /home/agent/workspace/.sandcastle/.env ] || { echo "pi-work: no .sandcastle/.env in the workspace repo" >&2; exit 1; }' \
      'set -a' \
      '. /home/agent/workspace/.sandcastle/.env' \
      'set +a' \
      'export PI_CODING_AGENT_SESSION_DIR=/home/agent/workspace/.sandcastle/pi-sessions' \
      'export TERM="${TERM:-xterm-256color}"' \
      'cd /home/agent/workspace || exit 1' \
      'if [ -n "${TMUX:-}" ]; then' \
      '  exec pi "$@"' \
      'fi' \
      'exec tmux -L pi-work -u new-session -A -s pi-work pi "$@"' \
      > /usr/local/bin/pi-work; \
    chmod 0755 /usr/local/bin/pi-work

# TODO: install your issue tracker's CLI here. See .sandcastle/SETUP_ISSUE_TRACKER.md

# Build-args for UID/GID alignment: sandcastle docker build-image
# defaults these to the host user's UID/GID so image-built files
# and bind-mounted files share an owner without runtime chown.
ARG AGENT_UID=1000
ARG AGENT_GID=1000

# Rename the base image's "node" user to "agent" and align UID/GID.
RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node

# Install pi coding agent (run as root before USER agent). __PI_CLI_PKG__ is
# pinned to the host's installed pi version at render/launch time (ADR-0010,
# issue #153): a host-side `pi update` changes this line, so the existing
# image-input hash gate (ADR-0007) rebuilds the image on the next launch.
RUN npm install -g __PI_CLI_PKG__

# pi provider/advisor config is NOT baked into the image (ADR-0007): the
# runner bind-mounts the provisioned copies read-only at
# /home/agent/.sandcastle-config/ and the ENTRYPOINT wrapper below copies
# them into /home/agent/.pi/agent/ at container start — provider/advisor
# edits take effect on the next launch without a rebuild. The dirs must
# pre-exist AND be agent-owned: a root-owned /home/agent/.pi/agent blocks
# pi's auth.json write at startup, which makes models.json fail to load
# entirely. Numeric IDs: the scaffold renames the node user's GID without
# creating an "agent" group, so chown agent:agent would fail.
RUN mkdir -p /home/agent/.pi/agent /home/agent/.sandcastle-config
COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh
RUN chmod 0755 /usr/local/bin/sandcastle-entrypoint.sh \
 && chown -R "$AGENT_UID:$AGENT_GID" /home/agent/.pi /home/agent/.sandcastle-config

USER ${AGENT_UID}:${AGENT_GID}
# Extensions baked into the image at pi user scope. The COPY is the baseline
# (also covers non-TUI flows); pi-tui.mts additionally re-syncs the loose
# files from the mounted repo at every container start. The second COPY
# brings the pi context files (APPEND_SYSTEM.md / AGENTS.md) into pi user
# scope — the sandbox mirror of your local ~/.pi/agent setup.
RUN mkdir -p /home/agent/.pi/agent
COPY --chown=${AGENT_UID}:${AGENT_GID} .pi/extensions/ /home/agent/.pi/agent/extensions/
COPY --chown=${AGENT_UID}:${AGENT_GID} .pi/agent/ /home/agent/.pi/agent/
RUN cd /home/agent && for p in __NPM_EXTENSIONS__ ; do pi install "npm:$p" --no-approve || exit 1; done
# Tools pi expects, baked so containers never need runtime downloads:
# fd + ripgrep go into pi's own tool dir (~/.pi/agent/bin — exactly where its
# auto-downloader would put them, so its checks short-circuit), uv enables
# the web_fetch Python runner ("no Python tool runner found" otherwise).
# Static musl builds; arch detected at build time (x86_64/aarch64 — anything
# else fails the build loudly). rg + uv verify against their published
# .sha256 sidecars; fd publishes none (accepted: HTTPS from GitHub releases).
RUN set -e; \
    case "$(uname -m)" in \
      x86_64) ARCH=x86_64 ;; \
      aarch64|arm64) ARCH=aarch64 ;; \
      *) echo "unsupported arch: $(uname -m)" >&2; exit 1 ;; \
    esac; \
    BIN=/home/agent/.pi/agent/bin; mkdir -p "$BIN"; \
    curl -fsSL "https://github.com/sharkdp/fd/releases/download/v10.5.0/fd-v10.5.0-$ARCH-unknown-linux-musl.tar.gz" | tar xz -C /tmp; \
    install -m 0755 "/tmp/fd-v10.5.0-$ARCH-unknown-linux-musl/fd" "$BIN/fd"; \
    curl -fsSL -o "/tmp/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz" "https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz"; \
    curl -fsSL -o /tmp/rg.sha256 "https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz.sha256"; \
    cd /tmp && sha256sum -c rg.sha256 && cd /home/agent; \
    tar xz -C /tmp -f "/tmp/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz"; \
    install -m 0755 "/tmp/ripgrep-15.2.0-$ARCH-unknown-linux-musl/rg" "$BIN/rg"; \
    curl -fsSL -o "/tmp/uv-$ARCH-unknown-linux-musl.tar.gz" "https://github.com/astral-sh/uv/releases/download/0.13.1/uv-$ARCH-unknown-linux-musl.tar.gz"; \
    curl -fsSL -o /tmp/uv.sha256 "https://github.com/astral-sh/uv/releases/download/0.13.1/uv-$ARCH-unknown-linux-musl.tar.gz.sha256"; \
    cd /tmp && sha256sum -c uv.sha256 && cd /home/agent; \
    tar xz -C /tmp -f "/tmp/uv-$ARCH-unknown-linux-musl.tar.gz"; \
    install -m 0755 "/tmp/uv-$ARCH-unknown-linux-musl/uv" "$BIN/uv"; \
    ln -sf uv "$BIN/uvx"; \
    rm -rf /tmp/fd-v10.5.0-* /tmp/ripgrep-15.2.0-* /tmp/uv-*-unknown-linux-musl /tmp/rg.sha256 /tmp/uv.sha256
# /usr/local/bin symlinks (root) make the tools visible on every PATH —
# ln -sf keeps this idempotent if the layer ever re-executes.
USER root
RUN ln -sf /home/agent/.pi/agent/bin/fd /usr/local/bin/fd \
 && ln -sf /home/agent/.pi/agent/bin/rg /usr/local/bin/rg \
 && ln -sf /home/agent/.pi/agent/bin/uv /usr/local/bin/uv \
 && ln -sf /home/agent/.pi/agent/bin/uvx /usr/local/bin/uvx
USER ${AGENT_UID}:${AGENT_GID}

WORKDIR /home/agent

# In worktree sandbox mode, Sandcastle bind-mounts the git worktree at /home/agent/workspace
# and overrides the working directory to /home/agent/workspace at container start.
# Structure your Dockerfile so that /home/agent/workspace can serve as the project root.
# ENTRYPOINT wrapper (ADR-0007): copies the mounted config into pi's dir, then
# execs the CMD — sandcastle starts containers with no command override, so
# the wrapper always runs and the CMD is the sandbox's PID-1 holder.
ENTRYPOINT ["/usr/local/bin/sandcastle-entrypoint.sh"]
# The CMD is the #225 stop-path holder (sandcastle-hold.sh, baked above):
# traps TERM to run the bounded ts-trial teardown (immediate ephemeral-node
# removal), then exits — ADR-0013. The entrypoint's exec makes it PID 1.
CMD ["/usr/local/bin/sandcastle-hold.sh"]
