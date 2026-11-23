FROM node:22-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
  ca-certificates \
  curl \
  jq \
  iproute2 \
  && rm -rf /var/lib/apt/lists/*

ARG AGENT_UID=1000
ARG AGENT_GID=1000

RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node

RUN npm install -g __PI_CLI_PKG__

RUN mkdir -p /home/agent/.pi/agent /opt/manager/ca /opt/manager/forwarder \
 && chown -R "$AGENT_UID:$AGENT_GID" /home/agent/.pi

ENV SSL_CERT_FILE=/opt/manager/ca/proxy-ca.pem
ENV NODE_EXTRA_CA_CERTS=/opt/manager/ca/proxy-ca.pem
ENV GIT_TERMINAL_PROMPT=0

USER ${AGENT_UID}:${AGENT_GID}
WORKDIR /home/agent

CMD ["sleep", "infinity"]
