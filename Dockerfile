# syntax=docker/dockerfile:1
FROM node:24.24.0-alpine3.25 AS base

FROM base AS backend-build
WORKDIR /build
COPY package.json package-lock.json tsconfig.json ./
RUN --mount=type=cache,id=rems-admin-public-npm,target=/root/.npm \
    MONGOMS_DISABLE_POSTINSTALL=1 npm ci --prefer-offline --no-audit --no-fund
COPY src ./src
RUN npm run build \
    && npm prune --omit=dev --ignore-scripts --no-audit --no-fund \
    && rm -rf node_modules/snyk node_modules/.bin/snyk \
    && rm -f node_modules/.package-lock.json

FROM base AS frontend-build
WORKDIR /build
COPY frontend/package*.json ./
RUN --mount=type=cache,id=rems-admin-public-npm,target=/root/.npm \
    npm install --prefer-offline --no-audit --no-fund
COPY frontend ./
RUN npm run build:production

FROM base AS runtime
RUN apk add --no-network alpine-baselayout-data \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
        /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* /usr/local/bin/docker-entrypoint.sh \
    && apk del --no-network alpine-baselayout busybox busybox-binsh ssl_client

FROM scratch
COPY --from=runtime / /
WORKDIR /rems-admin
COPY --chown=node:node --from=backend-build /build/dist ./src
COPY --chown=node:node --from=backend-build /build/node_modules ./node_modules
COPY --chown=node:node --from=frontend-build /build/dist ./frontend/dist
COPY --chown=node:node src/cds-library ./src/cds-library
COPY --chown=node:node .env dockerRunnerProd.cjs ./

ARG PORT=8090
ENV PORT=${PORT}

ARG FRONTEND_PORT=9090
ENV FRONTEND_PORT=${FRONTEND_PORT}

EXPOSE 8090
EXPOSE 8095
EXPOSE 9090
EXPOSE 9095

USER node
HEALTHCHECK --interval=45s --start-period=60s --timeout=10m --retries=10 \
    CMD ["node", "dockerRunnerProd.cjs", "healthcheck"]
CMD ["node", "dockerRunnerProd.cjs"]
