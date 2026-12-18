# Opt-in REMS Admin production image

Build from the REMS Admin repository root. The build uses the CDS Hooks submodule at the commit recorded by this repository.

```sh
git submodule update --init --recursive
docker build -f docker/production/Dockerfile -t rems-admin:production .
```

Build stages type-check and compile the backend with TypeScript and bundle the frontend with Vite. The frontend's separate TypeScript check currently reports errors in the existing UI sources. The runtime contains the compiled backend, FHIR resources, static frontend assets, and the backend's required npm dependencies. Node starts both HTTP listeners. The final image excludes the npm CLI, frontend dependencies, and optional backend dependencies.

## Run alongside the existing deployment

Use a Docker network that reaches the MongoDB instance. Supply the existing REMS Admin server settings in an environment file for this instance. Set `MONGO_URL` to the reachable MongoDB server URI without a database path, and set the database name in `MONGO_DB_NAME`. The image listens on ports 8090 and 9090 by default.

```sh
docker run --rm --network <rems-network> --env-file <admin-env-file> \
  -p 8090:8090 -p 9090:9090 rems-admin:production
```

The browser receives `RESOURCE_SERVER`, `VITE_AUTH`, `VITE_CLIENT`, and `VITE_REALM` from the container at runtime. Set `RESOURCE_SERVER` and `VITE_AUTH` to URLs that the browser can reach. For two Admin instances, supply separate environment files and port mappings, with the corresponding CORS origins in each backend's `WHITELIST`. The same image can serve both instances.

Scan the built image with the configured scanner.

```sh
coninv scan --no-scan-cache --no-sbom-cache rems-admin:production
```
