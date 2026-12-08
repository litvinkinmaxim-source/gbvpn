infra/panel — Remnawave (режим PROVISION_MODE=panel)

Compose скопирован из официального prod-стекa Remnawave v3 (backend:3,
Postgres 18.4, Valkey 9) — https://docs.rw/docs/install/unsupported/docker-compose

Здесь нужен, только когда выбираешь панель как провижинер нод и юзеров
(PROVISION_MODE=panel). По умолчанию репозиторий работает в режиме
node-agent (infra/node/bootstrap.sh) — xray и ноды свои, панель не нужна.

Запуск:
  cp .env.sample .env   # заполнить секреты и домены
  docker compose -f docker-compose.yml --env-file .env up -d

Переменные backend'а см. .env.sample (DATABASE_URL, APP_SECRET, PANEL_DOMAIN,
SUB_PUBLIC_DOMAIN); на каждой ноде ставится remnanode по инструкции панели, и
агент нашей control plane читает StatsService того же xray (адрес смотри в
конфиге ноды, по умолчанию 127.0.0.1:10085 — агент обязан ходить локально).