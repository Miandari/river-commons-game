# syntax=docker/dockerfile:1
# The game server image: the server bundle, the built client and the config files, run by Node 22 on
# Debian (slim) as a non-root user. deploy/compose.yaml runs it behind Caddy, as the research server
# (SITE=research), the play site (SITE=play) or both; docs/DEPLOY.md says how.
#
#   docker build -t river-game .
#
# DATA_DIR (/data) must be a volume: it holds the database, the archive and the backups, and each
# site has its own. The config folder is in the image, and deploy/compose.yaml mounts a config
# folder of the machine over it read-only (RESEARCH_CONFIG, PLAY_CONFIG, or the checkout's config/),
# so files can change without a new image (a restart loads them).

ARG NODE_IMAGE=node:22-bookworm-slim

# ---------------------------------------------------------------- build
# Every dependency, then `npm run build`: the client with Vite, the server with esbuild.
FROM ${NODE_IMAGE} AS build
WORKDIR /src
# The manifests first, so the npm ci layer is rebuilt only when they change.
# --ignore-scripts: npm ci runs `node-gyp rebuild` for better-sqlite3 even though it ships prebuilt
# binaries (prebuilds/linux-x64.node) and says "gypfile": false, and the slim image has no compiler.
# No package here needs its install script: esbuild and msgpackr-extract use their platform packages.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/engine/package.json packages/engine/
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/client/package.json apps/client/
COPY tests/e2e/package.json tests/e2e/
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY packages packages
COPY apps apps
RUN npm run build
# The packages the bundle imports, with what they need, at the lockfile's versions.
COPY deploy/runtime-deps.mjs deploy/
RUN node deploy/runtime-deps.mjs . /runtime

# ---------------------------------------------------------------- deps
# Only those packages, installed for production. better-sqlite3 ships a prebuilt binary for Linux,
# so nothing is compiled here (--ignore-scripts, as above); the last line proves it loads.
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY --from=build /runtime/package.json /runtime/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && node -e "const D = require('better-sqlite3'); new D(':memory:').prepare('select 1').get()"

# ---------------------------------------------------------------- runtime
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    PORT=2567 \
    DATA_DIR=/data \
    CONFIG_DIR=/app/config \
    CLIENT_DIR=/app/apps/client/dist
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
# The server's package.json says the bundle is an ES module ("type": "module").
COPY --from=build /src/apps/server/package.json apps/server/
COPY --from=build /src/apps/server/dist apps/server/dist
COPY --from=build /src/apps/client/dist apps/client/dist
COPY config config
# The code and config belong to root and cannot be changed by the server; only /data is its own.
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 2567
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Node runs as the container's main process (exec form, no shell or npm in between), so SIGTERM from
# `docker stop` reaches it and starts the drain: running games may finish for DRAIN_SECONDS.
CMD ["node", "--enable-source-maps", "apps/server/dist/index.js"]
