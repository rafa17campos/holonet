# holonet: build the web client, then run the server with Node's type stripping.
FROM node:26.15.1-alpine3.24@sha256:dd6f241b9c59c6b93629e3b597f4581a834bce342b9834a68cd6cb264abe113f AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY --chown=1000:1000 shared ./shared
COPY web ./web
RUN npx vite build web

FROM node:26.15.1-alpine3.24@sha256:dd6f241b9c59c6b93629e3b597f4581a834bce342b9834a68cd6cb264abe113f
# Pick up Alpine security fixes released after the base image, and drop npm:
# the server has no dependencies, and npm's bundled packages only add findings.
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
ENV NODE_ENV=production HOLONET_WEB_DIR=/app/web/dist HOLONET_DATA_DIR=/data
COPY --chown=1000:1000 package.json ./
COPY --chown=1000:1000 shared ./shared
COPY --chown=1000:1000 server ./server
COPY --from=web --chown=1000:1000 /src/web/dist ./web/dist
USER 1000:1000
EXPOSE 8095
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- "http://${HOLONET_LISTEN_HOST:-127.0.0.1}:${HOLONET_PORT:-8095}/healthz" || exit 1
CMD ["node", "server/main.ts"]
