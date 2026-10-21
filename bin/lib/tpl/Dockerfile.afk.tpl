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

# Install GitHub CLI
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
  | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
  && apt-get update && apt-get install -y gh \
  && rm -rf /var/lib/apt/lists/*

# Build-args for UID/GID alignment: sandcastle docker build-image
# defaults these to the host user's UID/GID so image-built files
# and bind-mounted files share an owner without runtime chown.
ARG AGENT_UID=1000
ARG AGENT_GID=1000

# Rename the base image's "node" user to "agent" and align UID/GID.
RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node

# Install pi coding agent (run as root before USER agent). __PI_CLI_PKG__ is
# pinned to the host's installed pi version at render/launch time (ADR-0010,
# issue #153) — the AFK image pins the CLI only (no package loop; ADR-0003).
RUN npm install -g __PI_CLI_PKG__

# Config staging (ADR-0007): the provisioned config is NOT baked — the
# launcher bind-mounts it read-only at /home/agent/.sandcastle-config/ and
# the ENTRYPOINT wrapper copies it into /home/agent/.pi/agent/ at container
# start, so provider/advisor edits take effect on the next launch without a
# rebuild. The dirs must exist and be agent-owned BEFORE startup — a
# root-owned ~/.pi/agent makes pi fail to load models.json. NOTE: the stock
# recipe renames the user but NOT the group (it stays "node"), so chown
# agent:agent would fail — use the numeric build args, same as the
# interactive Dockerfile.
RUN mkdir -p /home/agent/.pi/agent /home/agent/.sandcastle-config
COPY .sandcastle/entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh
RUN chmod 0755 /usr/local/bin/sandcastle-entrypoint.sh \
 && chown -R "$AGENT_UID:$AGENT_GID" /home/agent/.pi /home/agent/.sandcastle-config
USER ${AGENT_UID}:${AGENT_GID}

WORKDIR /home/agent

# In worktree sandbox mode, Sandcastle bind-mounts the git worktree at /home/agent/workspace
# and overrides the working directory to /home/agent/workspace at container start.
# Structure your Dockerfile so that /home/agent/workspace can serve as the project root.
# ENTRYPOINT wrapper (ADR-0007): copies the mounted config into pi's dir, then
# execs the CMD — sandcastle starts containers with no command override, so
# the wrapper always runs and the CMD is the sleep the sandbox expects.
ENTRYPOINT ["/usr/local/bin/sandcastle-entrypoint.sh"]
CMD ["sleep", "infinity"]
