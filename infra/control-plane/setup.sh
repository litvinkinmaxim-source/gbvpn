#!/usr/bin/env bash
# One-shot control plane setup on the same VPS as the node.
#
#   NODE_URL=http://87.232.123.99:10086 \
#   AGENT_TOKEN=... \
#   BOT_TOKEN=123:ABC \
#   PROFILES_JSON='[{...}]' \
#   bash infra/control-plane/setup.sh
#
# What it does: installs docker, adds swap on small boxes, writes .env with
# generated secrets, builds and starts db/api/worker/bot, pushes the schema,
# seeds the GB packages.
set -euo pipefail
cd "$(dirname "$0")"

NODE_ID="${NODE_ID:-node1}"
: "${NODE_URL:?NODE_URL is required, e.g. http://87.232.123.99:10086}"
: "${AGENT_TOKEN:?AGENT_TOKEN is required (from the node bootstrap)}"
: "${PROFILES_JSON:?PROFILES_JSON is required (printed by the node bootstrap)}"
: "${BOT_TOKEN:?BOT_TOKEN is required (@BotFather)}"
SUB_BASE_URL="${SUB_BASE_URL:-http://$(hostname -I | awk '{print $1}'):8080}"
ALERT_CHAT_ID="${ALERT_CHAT_ID:-}"

echo "==> docker"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null

echo "==> swap"
if ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "2G swap added"
fi

if [ ! -f .env ]; then
  echo "==> .env"
  POSTGRES_PASSWORD="$(openssl rand -hex 24)"
  INTERNAL_SHARED_SECRET="$(openssl rand -hex 32)"
  ADMIN_TOKEN="$(openssl rand -hex 32)"
  umask 077
  cat > .env <<EOF
DATABASE_URL=postgresql://gbvpn:${POSTGRES_PASSWORD}@db:5432/gbvpn
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
PORT=8080
SUB_BASE_URL=${SUB_BASE_URL}
CABINET_URL=
INTERNAL_SHARED_SECRET=${INTERNAL_SHARED_SECRET}
ADMIN_TOKEN=${ADMIN_TOKEN}
PANEL_BASE_URL=http://127.0.0.1:3000
PANEL_USERNAME=admin
PANEL_PASSWORD=unused
PANEL_KICK_ENDPOINT=
PROVISION_MODE=node-agent
POLL_INTERVAL_MS=30000
LOW_THRESHOLD_BYTES=1073741824
CRITICAL_THRESHOLD_BYTES=314572800
GRACE_BYTES=209715200
NODES_JSON=[{"id":"${NODE_ID}","url":"${NODE_URL}"}]
AGENT_TOKEN=${AGENT_TOKEN}
PROFILES_JSON=${PROFILES_JSON}
TELEGRAM_BOT_TOKEN=${BOT_TOKEN}
ALERT_CHAT_ID=${ALERT_CHAT_ID}
API_BASE_URL=http://api:8080
NEXT_PUBLIC_API_BASE=${SUB_BASE_URL}
NEXT_PUBLIC_BOT_NAME=change_me
EOF
  echo
  echo "ADMIN_TOKEN=${ADMIN_TOKEN}"
  echo "(saved to $PWD/.env; keep this token for the admin UI)"
  echo
else
  echo "==> .env already exists, keeping it"
fi

echo "==> build (first run takes a few minutes on 1 GB)"
docker compose build

echo "==> start"
docker compose up -d

echo "==> wait for api"
for _ in $(seq 1 60); do
  if curl -fsS localhost:8080/health >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS localhost:8080/health || { echo "API did not come up; check: docker compose logs api"; exit 1; }

echo "==> schema and packages"
docker compose run --rm api pnpm dbpush
docker compose run --rm api pnpm seed
docker compose restart api worker >/dev/null

if command -v ufw >/dev/null 2>&1; then
  ufw allow 8080/tcp >/dev/null 2>&1 || true
fi

cat <<EOF

Control plane is up.
  API:          ${SUB_BASE_URL}
  Subscription: ${SUB_BASE_URL}/sub/<token>
  Admin:        curl -H 'Authorization: Bearer <ADMIN_TOKEN>' ${SUB_BASE_URL}/admin/stats

Next:
  1. open the bot, send /start — a user and a node identity are created
  2. /buy — the Stars invoice button appears
  3. /sub — import the subscription into Hiddify and check the remaining GB
  4. logs: docker compose logs -f api worker bot
EOF