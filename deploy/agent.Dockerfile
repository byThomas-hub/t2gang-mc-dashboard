# syntax=docker/dockerfile:1
# mcd-agent : petite API interne qui (re)crée les conteneurs Minecraft via Docker Compose.
FROM docker:29.9.3-cli AS dockercli

FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/agent/package.json apps/agent/
RUN npm ci -w @mcd/shared -w @mcd/agent --include-workspace-root=false
COPY packages/shared packages/shared
COPY apps/agent apps/agent
RUN npm run build -w @mcd/shared && npm run build -w @mcd/agent

FROM node:24-trixie-slim AS runtime
ENV NODE_ENV=production HOME=/tmp
WORKDIR /app
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=dockercli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=build /app/packages/shared/package.json packages/shared/package.json
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/agent/package.json apps/agent/package.json
COPY --from=build /app/apps/agent/dist apps/agent/dist
# Seule dépendance : le paquet partagé (lien du workspace)
RUN mkdir -p node_modules/@mcd && ln -s ../../packages/shared node_modules/@mcd/shared
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/agent/dist/index.js"]
