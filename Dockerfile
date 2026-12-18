FROM node:24.24.0-alpine3.25 AS dependencies
RUN npm install --global npm@11.21.2

WORKDIR /rems-admin
COPY package*.json ./
RUN npm install

WORKDIR /rems-admin/frontend
COPY frontend/package*.json ./
# The frontend starts with Vite. Leave lint tools out of the image.
RUN npm pkg delete \
        devDependencies.@eslint/js \
        devDependencies.eslint \
        devDependencies.eslint-plugin-react-hooks \
        devDependencies.eslint-plugin-react-refresh \
        devDependencies.globals \
        devDependencies.typescript-eslint \
    && npm install

FROM alpine:3.25
RUN --mount=type=secret,id=build_ca,target=/etc/ssl/certs/ca-certificates.crt \
    apk add --no-cache libstdc++ libatomic \
    && apk upgrade --no-cache busybox busybox-binsh ssl_client
COPY --from=dependencies /usr/local/bin/node /usr/local/bin/

WORKDIR /rems-admin
ARG PORT=8090
ENV PORT=${PORT}

ARG FRONTEND_PORT=9090
ENV FRONTEND_PORT=${FRONTEND_PORT}

COPY --from=dependencies /rems-admin/package.json ./
# The FHIR package declares tools and a key converter that Admin does not use at runtime.
COPY --from=dependencies \
    --exclude=snyk --exclude=.bin/snyk \
    --exclude=eslint --exclude=.bin/eslint --exclude=@humanwhocodes \
    --exclude=jwk-to-pem \
    /rems-admin/node_modules/ ./node_modules/
COPY --from=dependencies /rems-admin/frontend/ ./frontend/
COPY .env tsconfig.json dockerRunnerProd.sh ./
COPY src ./src

COPY frontend/index.html frontend/tsconfig*.json frontend/vite.config.ts ./frontend/
COPY frontend/public ./frontend/public
COPY frontend/src ./frontend/src

EXPOSE 8090
EXPOSE 8095
EXPOSE 9090
EXPOSE 9095

HEALTHCHECK --interval=45s --start-period=60s --timeout=10m --retries=10 CMD (wget --no-verbose --tries=1 --spider http://localhost:${PORT} && wget --no-verbose --tries=1 --spider http://localhost:${FRONTEND_PORT}) || exit 1
CMD ["./dockerRunnerProd.sh"]
