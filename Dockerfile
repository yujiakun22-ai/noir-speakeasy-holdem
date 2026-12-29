# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS base
WORKDIR /app

# Install workspace dependencies
COPY package.json tsconfig.base.json pnpm-workspace.yaml ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/shared/tsconfig.json ./packages/shared/tsconfig.json
COPY apps/server/package.json ./apps/server/package.json
COPY apps/server/tsconfig.json ./apps/server/tsconfig.json
COPY apps/server/tsconfig.build.json ./apps/server/tsconfig.build.json
COPY apps/client/package.json ./apps/client/package.json
COPY apps/client/tsconfig.json ./apps/client/tsconfig.json

RUN npm install

# Copy workspace source and build client + server
COPY packages ./packages
COPY apps ./apps

RUN npm run build

ENV NODE_ENV=production
ENV PORT=3001
ENV DB_PATH=/app/data/speakeasy.db

RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 3001

CMD ["npm", "--workspace", "@noir-holdem/server", "run", "start"]
