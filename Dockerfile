FROM node:20-alpine AS workspace
WORKDIR /app
RUN npm install --global pnpm@10.34.9
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY api/package.json ./api/package.json

FROM workspace AS build
RUN pnpm --filter ./api install --frozen-lockfile
COPY api/tsconfig.json ./api/tsconfig.json
COPY api/src ./api/src
RUN pnpm --filter ./api run build

FROM workspace AS production-dependencies
RUN pnpm --filter ./api install --prod --frozen-lockfile

FROM node:20-alpine AS runtime
WORKDIR /app/api
RUN apk add --no-cache curl postgresql-client
ENV NODE_ENV=production
COPY --from=production-dependencies /app/node_modules /app/node_modules
COPY --from=production-dependencies /app/api/node_modules ./node_modules
COPY --from=build /app/api/dist ./dist
COPY api/src/modules/meeting-notes/migrations ./src/modules/meeting-notes/migrations
COPY api/src/modules/content-library/migrations ./src/modules/content-library/migrations
COPY api/src/modules/ceo/migrations ./src/modules/ceo/migrations
COPY api/src/db/migrations ./src/db/migrations
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 CMD curl -f http://localhost:3000/health || exit 1
CMD ["node", "dist/server.js"]
