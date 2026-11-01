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

ARG AGENT_UID=1000
ARG AGENT_GID=1000

RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node

RUN npm install -g __PI_CLI_PKG__

RUN mkdir -p /home/agent/.pi/agent /home/agent/.sandcastle-config
COPY .sandcastle/entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh
RUN chmod 0755 /usr/local/bin/sandcastle-entrypoint.sh \
 && chown -R "$AGENT_UID:$AGENT_GID" /home/agent/.pi /home/agent/.sandcastle-config
USER ${AGENT_UID}:${AGENT_GID}

WORKDIR /home/agent

ENTRYPOINT ["/usr/local/bin/sandcastle-entrypoint.sh"]
CMD ["sleep", "infinity"]
