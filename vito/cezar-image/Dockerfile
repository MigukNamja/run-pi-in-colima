FROM node:22-bookworm AS build
ARG NPM_VERSION
RUN node -e 'const [a,b,c]=process.versions.node.split(".").map(Number);const ok=a>=26||(a===24&&(b>15||(b===15&&c>=0)))||(a===22&&(b>22||(b===22&&c>=2)));if(!ok){console.error("npm needs node ^22.22.2 || ^24.15.0 || >=26.0.0, got "+process.versions.node);process.exit(1)}' \
  && npm install -g --no-audit --no-fund "npm@$NPM_VERSION"
WORKDIR /src
COPY cezar/ ./
RUN npm ci --no-audit --no-fund && npm run build && npm prune --omit=dev

FROM node:22-bookworm
ARG CEZAR_SHA
ARG PI_CLI_PKG
ARG WEB_ACCESS_PKG
ARG GITLEAKS_VERSION
ARG GITLEAKS_SHA256_X64
ARG GITLEAKS_SHA256_ARM64
ARG RW_VERSION
ARG NPM_VERSION
ARG MARKDOWN_VERSION
LABEL runpi.cezar-image.sha=$CEZAR_SHA
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash git jq curl ca-certificates gnupg gcc libc6-dev python3 python3-dev python3-venv \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update && apt-get install -y --no-install-recommends gh \
  && rm -rf /var/lib/apt/lists/*
RUN node -e 'const [a,b,c]=process.versions.node.split(".").map(Number);const ok=a>=26||(a===24&&(b>15||(b===15&&c>=0)))||(a===22&&(b>22||(b===22&&c>=2)));if(!ok){console.error("npm needs node ^22.22.2 || ^24.15.0 || >=26.0.0, got "+process.versions.node);process.exit(1)}' \
  && npm install -g --no-audit --no-fund "npm@$NPM_VERSION"
COPY image/ /opt/image/
RUN case "$MARKDOWN_VERSION" in [0-9]*.[0-9]*.[0-9]*) ;; *) echo "MARKDOWN_VERSION must pin a version, got '$MARKDOWN_VERSION'" >&2; exit 1 ;; esac \
  && python3 -m venv /opt/md2html \
  && /opt/md2html/bin/pip install --quiet --no-cache-dir --disable-pip-version-check "markdown==$MARKDOWN_VERSION" \
  && install -m 0755 /opt/image/md2html.sh /usr/local/bin/md2html
RUN case "$PI_CLI_PKG" in @*/*@[0-9]*) ;; *) echo "PI_CLI_PKG must pin a version, got '$PI_CLI_PKG'" >&2; exit 1 ;; esac \
  && npm install -g --no-audit --no-fund "$PI_CLI_PKG" \
  && bash /opt/image/image-install.sh
RUN case "$WEB_ACCESS_PKG" in pi-web-access@[0-9]*) ;; *) echo "WEB_ACCESS_PKG must pin a version, got '$WEB_ACCESS_PKG'" >&2; exit 1 ;; esac \
  && npm install --no-audit --no-fund --omit=dev --legacy-peer-deps --prefix /opt/web-access "$WEB_ACCESS_PKG" \
  && test -f /opt/web-access/node_modules/pi-web-access/dist/index.js
COPY --from=build /src /opt/cezar
COPY src/cezarimage/cezarimage-entry.mjs src/cezarimage/cezarimage-forward.mjs src/cezarimage/cezarimage-shared.mjs /opt/entry/
ENV PI_OFFLINE=1
ENV ZANITY_STORE=/tmp/zanity-vectors.db
RUN git config --system http.https://github.com/.extraHeader 'Authorization: Basic placeholder'
RUN useradd -m -u 10001 cezar && mkdir -p /work && chown cezar /work
USER cezar
WORKDIR /work
ENTRYPOINT ["node", "/opt/entry/cezarimage-entry.mjs"]
