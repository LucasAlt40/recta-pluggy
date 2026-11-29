# Recta production image: API + built web app + Prisma CLI (for the one-shot migration container).
# Built on the Mac for the Raspberry Pi (linux/arm64): npm run release
# No secret goes in here: everything comes from the server's .env at run time.

FROM node:24-trixie-slim AS base
# openssl: needed by Prisma's migration engine.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV HUSKY=0 PRISMA_HIDE_UPDATE_MESSAGE=1 CHECKPOINT_DISABLE=1

FROM base AS manifests
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

FROM manifests AS build
RUN npm ci --no-audit --no-fund
COPY apps ./apps
RUN npm run build -w apps/api && npm run build -w apps/web

FROM manifests AS prod-deps
RUN npm ci --omit=dev -w apps/api --no-audit --no-fund \
 && mkdir -p apps/api/node_modules \
 && npm cache clean --force

FROM base AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    WEB_DIST_DIR=/app/apps/web/dist \
    MIGRATE_ON_START=false
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/api/node_modules ./apps/api/node_modules
COPY package.json ./
COPY apps/api/package.json apps/api/prisma.config.ts ./apps/api/
COPY apps/api/prisma ./apps/api/prisma
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
WORKDIR /app/apps/api
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
