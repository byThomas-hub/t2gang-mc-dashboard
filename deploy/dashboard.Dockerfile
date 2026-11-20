# syntax=docker/dockerfile:1
# Image du dashboard : construit l'interface et l'API, puis ne garde que le nécessaire.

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
# Le dossier de données appartient à l'utilisateur non-root `node` (uid 1000) :
# un volume nommé vide hérite de ces droits au premier lancement.
RUN mkdir -p /var/lib/mcd && chown node:node /var/lib/mcd
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "apps/api/dist/index.js"]
