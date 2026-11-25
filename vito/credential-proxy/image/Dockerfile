FROM node:22-alpine
RUN apk add --no-cache openssl
WORKDIR /opt/vitoproxy
COPY src/ ./src/
ENV PROXY_PORT=3128
EXPOSE 3128
CMD ["node", "src/vitoproxy/vitoproxy-main.mjs"]
