FROM node:22-bookworm

# Install system dependencies
RUN apt-get update && apt-get install -y \
  git \
  curl \
  jq \
  && rm -rf /var/lib/apt/lists/*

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
