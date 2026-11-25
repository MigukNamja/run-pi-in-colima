FROM node:22-alpine AS build
WORKDIR /src
COPY cezar/ ./
RUN npm ci --no-audit --no-fund && npm run build && npm prune --omit=dev

FROM node:22-alpine
ARG CEZAR_SHA
LABEL runpi.cezar-image.sha=$CEZAR_SHA
RUN apk add --no-cache git
COPY --from=build /src /opt/cezar
COPY src/cezarimage/cezarimage-entry.mjs src/cezarimage/cezarimage-shared.mjs /opt/entry/
RUN adduser -D -u 10001 cezar && mkdir -p /work && chown cezar /work
USER cezar
WORKDIR /work
ENTRYPOINT ["node", "/opt/entry/cezarimage-entry.mjs"]
