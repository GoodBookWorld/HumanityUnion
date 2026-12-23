# syntax=docker/dockerfile:1

FROM node:20-alpine AS base
RUN corepack enable && corepack prepare pnpm@11.9.0 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/types/package.json packages/types/
COPY packages/media-registry/package.json packages/media-registry/
COPY packages/geography/package.json packages/geography/
RUN pnpm install --frozen-lockfile

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web ./apps/web
# Only the shared comparator and packaged catalogs are needed from API at build time.
COPY scripts/check-web-ui-catalog-parity.mjs ./scripts/
COPY apps/api/src/modules/web-ui-message-packs/web-ui-catalog-parity.ts ./apps/api/src/modules/web-ui-message-packs/
COPY apps/api/assets/packaged-web-ui-catalogs ./apps/api/assets/packaged-web-ui-catalogs
COPY packages/types ./packages/types
COPY packages/media-registry ./packages/media-registry
COPY packages/geography ./packages/geography

ARG NEXT_PUBLIC_API_BASE_URL=http://localhost:4000
ARG NEXT_PUBLIC_SITE_URL=http://localhost:3000
ARG NEXT_PUBLIC_PLATFORM_MODE=production
# HU-RRP-FINAL-05A — bake public RRP entry at build time (default OFF).
# Runtime-only env will not flip Join/workspace apply UI after `next build`.
ARG NEXT_PUBLIC_RRP_APPLICATION_ENTRY_ENABLED=false
# Account deletion control is baked at build time (default OFF).
# Runtime-only env will not show it in Account Security after `next build`.
ARG NEXT_PUBLIC_ACCOUNT_DELETION_ENABLED=false
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_PUBLIC_API_BASE_URL=$NEXT_PUBLIC_API_BASE_URL
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL
ENV NEXT_PUBLIC_PLATFORM_MODE=$NEXT_PUBLIC_PLATFORM_MODE
ENV NEXT_PUBLIC_RRP_APPLICATION_ENTRY_ENABLED=$NEXT_PUBLIC_RRP_APPLICATION_ENTRY_ENABLED
ENV NEXT_PUBLIC_ACCOUNT_DELETION_ENABLED=$NEXT_PUBLIC_ACCOUNT_DELETION_ENABLED

RUN pnpm --filter @hu/web build

FROM node:20-alpine AS runner
RUN apk add --no-cache wget
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs --ingroup nodejs

# Next standalone output first, then overlay public + static (required for Next 16).
# Standalone does not embed apps/web/public; geography JSON must be copied explicitly.
# Overlay order matters: copy public AFTER standalone so it cannot be clobbered.
COPY --from=build --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/public ./apps/web/public
COPY --from=build --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "apps/web/server.js"]
