FROM node:22-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@9 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml ./
COPY packages ./packages
COPY apps/web ./apps/web
COPY apps/api ./apps/api
RUN pnpm install --no-frozen-lockfile --prod=false
RUN pnpm -C apps/web build
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["pnpm", "run", "start:web"]