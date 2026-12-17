# syntax=docker/dockerfile:1
FROM node:24.24.0-alpine3.25 AS node-base

FROM node-base AS backend-build
WORKDIR /build
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --omit=optional --no-audit --no-fund
COPY src ./src
RUN ./node_modules/.bin/tsc --rootDir src --outDir /artifacts/backend

FROM node-base AS backend-dependencies
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --no-audit --no-fund

FROM node-base AS frontend-build
WORKDIR /build/frontend
COPY frontend/package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; \
    else npm install --no-audit --no-fund; fi
COPY frontend ./
COPY docker/production/vite.config.mjs ./vite.production.config.mjs
RUN ./node_modules/.bin/vite build --config vite.production.config.mjs

FROM node-base AS runtime-files
RUN --mount=type=secret,id=apk-ca,target=/etc/ssl/certs/ca-certificates.crt,mode=0444 \
    apk add --no-cache --upgrade 'busybox>=1.38.0-r10' 'busybox-binsh>=1.38.0-r10' 'ssl_client>=1.38.0-r10'
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*

FROM scratch AS production
COPY --from=runtime-files / /
ENV NODE_ENV=production PORT=8090 FRONTEND_PORT=9090
WORKDIR /rems-admin
COPY --chown=node:node --from=backend-dependencies /build/node_modules ./node_modules
COPY --chown=node:node --from=backend-build /artifacts/backend ./src
COPY --chown=node:node src/cds-library ./src/cds-library
COPY --chown=node:node --from=frontend-build /build/frontend/dist ./frontend/dist
COPY --chown=node:node docker/production/start.cjs docker/production/healthcheck.cjs ./docker/production/

USER node
EXPOSE 8090 9090
HEALTHCHECK --interval=45s --start-period=60s --timeout=5s \
    CMD ["/usr/local/bin/node", "docker/production/healthcheck.cjs"]
CMD ["/usr/local/bin/node", "docker/production/start.cjs"]
