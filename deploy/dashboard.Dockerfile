# syntax=docker/dockerfile:1
# Image du dashboard : construit l'interface et l'API, puis ne garde que le nécessaire.

# restic (sauvegardes) : binaire officiel, vérifié par son empreinte SHA256
FROM debian:trixie-slim AS restic
ARG TARGETARCH
ARG RESTIC_VERSION=0.19.1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl bzip2 && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) SUM=f415415624dcc452f2a02b8c33641791a8c6d6d3b65bbb3543fcf9a25151585c ;; \
      arm64) SUM=a5f64aaab53d51e311fa3829124c5b703f2d14cf187d8640b6be3b2b49376465 ;; \
      *) echo "architecture non gérée : $TARGETARCH"; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/restic.bz2 "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_${TARGETARCH}.bz2"; \
    echo "$SUM  /tmp/restic.bz2" | sha256sum -c -; \
    bunzip2 /tmp/restic.bz2; install -m 0755 /tmp/restic /usr/local/bin/restic; restic version

FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY . .
RUN npm run build \
 && npm prune --omit=dev

FROM node:24-trixie-slim AS runtime
ENV NODE_ENV=production \
    DATA_DIR=/var/lib/mcd \
    RESTIC_CACHE_DIR=/var/lib/mcd/restic-cache \
    WEB_DIST=/app/apps/web/dist \
    PORT=3000
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./
COPY --from=build /app/packages/shared/package.json ./packages/shared/
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/api/package.json ./apps/api/
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=restic /usr/local/bin/restic /usr/local/bin/restic
# Le dossier de données appartient à l'utilisateur non-root `node` (uid 1000) :
# un volume nommé vide hérite de ces droits au premier lancement.
RUN mkdir -p /var/lib/mcd /backups && chown node:node /var/lib/mcd /backups
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "apps/api/dist/index.js"]
