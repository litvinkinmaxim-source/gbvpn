# Root image: billing API (server app). The web UI has apps/web/Dockerfile, the bot apps/bot/Dockerfile.
FROM node:22-slim

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_ENV=production \
    PRISMA_SKIP_POSTINSTALL_GENERATE=1

RUN corepack enable && corepack prepare pnpm@9 --activate

WORKDIR /app
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml tsconfig.base.json tsconfig.json vitest.config.ts ./
COPY packages ./packages
COPY apps ./apps

RUN pnpm install --no-frozen-lockfile --prod=false

# Generate the Prisma client (needs the prisma devDependency, hence --prod=false
# above; NODE_ENV=production would have skipped devDependencies entirely).
# SKIP_AUTOINSTALL stops the CLI from re-fetching @prisma/client inside the build.
ENV PRISMA_GENERATE_SKIP_AUTOINSTALL=true
RUN pnpm prisma:generate

# Smoke test at build time: unit tests, typecheck, import the worker and the
# bot, build the Next cabinet, then boot the gateway (API + cabinet) and hit
# the API's /health through it.
RUN pnpm test
RUN pnpm typecheck
RUN node --import tsx -e "Promise.all([import('./apps/api/src/worker.ts'), import('./apps/bot/src/bot.ts')]).then(()=>console.log('worker/bot imports ok'))"
RUN pnpm build:web
RUN node apps/gateway/server.mjs > /tmp/api.log 2>&1 & \
    sleep 8; \
    cat /tmp/api.log; \
    node -e "fetch('http://127.0.0.1:8080/health').then(async r=>{console.log('health', await r.text()); process.exit(0)}).catch(e=>{console.error('no health:', e.message); process.exit(1)})"

# Cloud Run provides $PORT. The gateway serves the cabinet and proxies the API
# routes (/health, /sub, /internal, /admin, /webhooks) to the API process.
EXPOSE 8080

CMD ["node", "apps/gateway/server.mjs"]