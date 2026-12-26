# syntax=docker/dockerfile:1
# Build context: the repository root (see compose.yaml).
#
# Stages:
#   deps     install all dependencies (workspace root + api)
#   build    compile TypeScript and generate the Prisma client;
#            also used by the one-off "migrate" job (has the Prisma CLI)
#   runtime  production image: compiled JS + production dependencies only,
#            runs as the unprivileged "node" user

FROM node:24-alpine AS base
WORKDIR /repo

FROM base AS deps
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
RUN npm ci --workspace @shop/api --include-workspace-root

FROM deps AS build
COPY tsconfig.base.json ./
COPY apps/api apps/api
RUN npm run build --workspace @shop/api

FROM base AS runtime
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
RUN npm ci --workspace @shop/api --omit=dev && npm cache clean --force
COPY --from=build /repo/apps/api/dist apps/api/dist
# Uploaded product images; mount a volume here to keep them across deploys.
RUN mkdir -p /repo/uploads/products && chown -R node:node /repo/uploads
WORKDIR /repo/apps/api
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]
