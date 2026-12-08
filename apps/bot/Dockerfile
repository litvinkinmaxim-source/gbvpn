# Node 22 runtime; source is mounted so the image never needs app code.
FROM node:22-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@9 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml ./
COPY packages ./packages
# apps/api is copied because the root postinstall runs prisma generate at apps/api.
COPY apps/api ./apps/api
COPY apps/bot ./apps/bot
RUN pnpm install --no-frozen-lockfile
# Warm the npx cache so container start does not pay the download cost.
RUN npx --yes tsx@4.19.2 --version
CMD ["npx", "--yes", "tsx@4.19.2", "apps/bot/src/index.ts"]