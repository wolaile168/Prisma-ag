FROM node:alpine3.22

WORKDIR /app

ENV NODE_ENV=production

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

RUN apk update && apk upgrade && \
    apk add --no-cache openssl curl gcompat iproute2 coreutils bash ca-certificates

COPY index.js index.html ./

EXPOSE 3000/tcp

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${SERVER_PORT:-${PORT:-3000}}/" >/dev/null 2>&1 || exit 1

CMD ["node", "index.js"]
