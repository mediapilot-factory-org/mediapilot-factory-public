# syntax=docker/dockerfile:1.20.0@sha256:26147acbda4f14c5add9946e2fd2ed543fc402884fd75146bd342a7f6271dc1d
FROM node:24.18.0-slim AS build

WORKDIR /app

RUN corepack enable \
  && corepack prepare pnpm@11.13.0 --activate

COPY --parents \
  package.json \
  pnpm-lock.yaml \
  pnpm-workspace.yaml \
  apps/core-api/package.json \
  packages/domain/package.json \
  packages/application/package.json \
  packages/contracts/package.json \
  packages/db/package.json \
  packages/object-storage-s3/package.json \
  ./

RUN pnpm install --frozen-lockfile --filter @mediapilot/core-api...

COPY --parents \
  apps/core-api \
  packages/domain \
  packages/application \
  packages/contracts \
  packages/db \
  packages/object-storage-s3 \
  ops/editorial/prepare-review-set.mjs \
  ./

RUN pnpm --filter @mediapilot/domain build \
  && pnpm --filter @mediapilot/application build \
  && pnpm --filter @mediapilot/contracts build \
  && pnpm --filter @mediapilot/db build \
  && pnpm --filter @mediapilot/object-storage-s3 build \
  && pnpm --filter @mediapilot/core-api check \
  && pnpm --filter @mediapilot/core-api test \
  && pnpm --filter @mediapilot/core-api build


FROM node:24.18.0-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

RUN corepack enable \
  && corepack prepare pnpm@11.13.0 --activate

COPY --parents \
  package.json \
  pnpm-lock.yaml \
  pnpm-workspace.yaml \
  apps/core-api/package.json \
  packages/domain/package.json \
  packages/application/package.json \
  packages/contracts/package.json \
  packages/db/package.json \
  packages/object-storage-s3/package.json \
  ./

RUN pnpm install --prod --frozen-lockfile --filter @mediapilot/core-api...

COPY --parents --from=build \
  /app/./apps/core-api/dist \
  /app/./packages/domain/dist \
  /app/./packages/application/dist \
  /app/./packages/contracts/dist \
  /app/./packages/db/dist \
  /app/./packages/object-storage-s3/dist \
  ./

WORKDIR /app/apps/core-api

EXPOSE 3000

USER node

CMD ["node", "dist/server.js"]
