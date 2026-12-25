FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /app
COPY package*.json tsconfig.base.json ./
COPY packages ./packages
RUN npm ci && npm run build && npm prune --omit=dev

FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/agent/package.json ./packages/agent/package.json
COPY --from=build /app/packages/agent/dist ./packages/agent/dist
COPY --from=build /app/packages/core/package.json ./packages/core/package.json
COPY --from=build /app/packages/core/dist ./packages/core/dist
COPY --from=build /app/packages/web/package.json ./packages/web/package.json
COPY --from=build /app/packages/web/dist ./packages/web/dist
COPY deploy/kubernetes/test-support/agent-recovery/*.mjs ./deploy/kubernetes/test-support/agent-recovery/
COPY packages/agent/test/fixtures/crash-postgres-shared-worker.mjs ./packages/agent/test/fixtures/crash-postgres-shared-worker.mjs
COPY packages/agent/test/fixtures/replacement-postgres-shared-worker.mjs ./packages/agent/test/fixtures/replacement-postgres-shared-worker.mjs
CMD ["node", "deploy/kubernetes/test-support/agent-recovery/recovery.mjs", "idle"]
