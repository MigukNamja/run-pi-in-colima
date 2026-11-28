FROM node:22-bookworm AS build
WORKDIR /src
COPY cezar/ ./
RUN npm ci --no-audit --no-fund && npm run build && npm prune --omit=dev

FROM node:22-bookworm
ARG CEZAR_SHA
ARG PI_CLI_PKG
ARG GITLEAKS_VERSION
ARG GITLEAKS_SHA256_X64
ARG GITLEAKS_SHA256_ARM64
ARG RW_VERSION
LABEL runpi.cezar-image.sha=$CEZAR_SHA
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash git jq curl ca-certificates gnupg gcc libc6-dev python3 python3-dev python3-venv \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update && apt-get install -y --no-install-recommends gh \
  && rm -rf /var/lib/apt/lists/*
COPY image/ /opt/image/
RUN case "$PI_CLI_PKG" in @*/*@[0-9]*) ;; *) echo "PI_CLI_PKG must pin a version, got '$PI_CLI_PKG'" >&2; exit 1 ;; esac \
  && npm install -g --no-audit --no-fund "$PI_CLI_PKG" \
  && bash /opt/image/image-install.sh
COPY --from=build /src /opt/cezar
COPY src/cezarimage/cezarimage-entry.mjs src/cezarimage/cezarimage-forward.mjs src/cezarimage/cezarimage-shared.mjs /opt/entry/
ENV PI_OFFLINE=1
RUN useradd -m -u 10001 cezar && mkdir -p /work && chown cezar /work
USER cezar
WORKDIR /work
ENTRYPOINT ["node", "/opt/entry/cezarimage-entry.mjs"]
