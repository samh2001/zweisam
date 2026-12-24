# syntax=docker/dockerfile:1
# Zweisam – Haushalts- und Paardashboard. Bauen: docker build -t zweisam .   (bzw. über deploy/server/docker-compose.yml)

# ---------- Build: Oberfläche + Server bündeln
FROM node:22-bookworm-slim AS build
# Compiler nur als Rückfall, falls für die Plattform kein vorgebautes better-sqlite3 verfügbar ist
ARG BUILD_TOOLS=1
WORKDIR /app
RUN if [ "$BUILD_TOOLS" = "1" ]; then apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*; fi
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts ./
COPY shared shared
COPY server server
COPY web web
RUN npm run build

# ---------- Nur Laufzeit-Abhängigkeiten
FROM node:22-bookworm-slim AS deps
ARG BUILD_TOOLS=1
WORKDIR /app
RUN if [ "$BUILD_TOOLS" = "1" ]; then apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*; fi
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# ---------- Laufzeit
FROM node:22-bookworm-slim
ARG APP_VERSION=1.0.0
LABEL org.opencontainers.image.title="Zweisam" org.opencontainers.image.version="${APP_VERSION}"
ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    DATA_DIR=/data \
    PORT=8080 \
    HOST=0.0.0.0 \
    TZ=Europe/Berlin
# /turn: Einstellungen für den Anruf-Vermittler (eigenes Volume, siehe deploy/server)
RUN mkdir -p /data /turn && chown node:node /data /turn
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server/index.js"]
