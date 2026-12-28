# Runbook: от нуля до первого проданного гигабайта

Три шага, каждый проверяем. Всё, что нельзя проверить без реальных сервисов
(VPS, бот, Stars), собрано здесь по порядку.

## 0. Локально (проверка кода)

```bash
pnpm install
pnpm prisma:generate
docker compose up -d db
pnpm dbpush
pnpm seed
pnpm dev:api & pnpm dev:worker & pnpm dev:bot & pnpm dev:web
curl localhost:8080/health
```

## 1. Нода

1. Купить VPS: Ubuntu 24.04, 1 vCPU / 1 ГБ достаточно для старта; провайдер —
   вне РФ, лучше два разных ASN под первый же месяц.
2. Открыть порты: `22/tcp`, `443/tcp`, `10086/tcp`, для Hysteria2 ещё `443/udp`
   и диапазон port hopping `20000-52000/udp` (скрипт делает это сам через ufw
   и iptables REDIRECT на порт Hysteria2).
3. Поставить ноду (ключ SSH и токен агента — свои):

```bash
AGENT_TOKEN="$(openssl rand -hex 24)" \
GBVPN_RAW="https://raw.githubusercontent.com/<owner>/<repo>/main" \
bash infra/node/bootstrap.sh
```

Опционально, для обхода блокировки IP:

```bash
# WS за Cloudflare (A-запись proxied, origin :8443, TLS Full strict)
WS_DOMAIN=ws.example.com WS_PATH=/ws ACME_EMAIL=you@example.com ...
# Hysteria2 по UDP (сертификат через ACME; нужен свободный домен)
HY2_DOMAIN=udp.example.com ...
```

Скрипт в конце печатает готовые `NODES_JSON`, `AGENT_TOKEN`, `PROFILES_JSON` —
это всё, что нужно control plane.

4. Проверка ноды:

```bash
curl http://<ip>:10086/health          # {"ok":true,...}
xray api statsquery -s 127.0.0.1:10085 --pattern user   # на самой ноде
```

Если `addUser` ругается на форму JSON — на ноде посмотреть `xray api help adu`,
вписать рабочий вариант в `XRAY_ADU_JSON` (агент сам перебирает три известных
формы и запоминает рабочую, так что обычно ничего делать не нужно).

## 2. Бот и .env

1. `@BotFather` → `/newbot` → токен.
2. `cp .env.example .env`, заполнить:
   - `DATABASE_URL` (Postgres control plane; для старта — тот же VPS с docker compose db),
   - `INTERNAL_SHARED_SECRET`, `ADMIN_TOKEN` — `openssl rand -hex 32`,
   - `TELEGRAM_BOT_TOKEN`,
   - `SUB_BASE_URL` — публичный https-домен API (`https://api.example.com`),
   - `NODES_JSON`, `AGENT_TOKEN`, `PROFILES_JSON` из вывода bootstrap,
   - `ALERT_CHAT_ID` — свой chat_id для алертов.
3. Запуск: `docker compose up -d` (db, api, worker, bot, web) либо `pnpm dev:*`.
4. Проверка: `/start` в боте → появляется юзер; `/balance` → 0 ГБ; в БД
   `select state, balance_bytes from "User";`.

## 3. Оплата Stars (тестовый режим)

Stars в тесте: у бота нет sandbox, поэтому проверяется минимальным пакетом
(1–10 ⭐) с реального аккаунта, дальше возврат Stars не нужен — они ваши.

1. `pnpm seed` — пакеты и цены.
2. В боте: `/buy` → пакет → кнопка «Оплатить» → оплатить.
3. Ожидаемо: `successful_payment` → `POST /internal/payments/credit` →
   баланс вырос, в БД `Order.status = 'credited'`, `Payment` с
   `provider/external_id = stars/<charge_id>`; повторный вебхук не задваивает.
4. Если баланс не пришёл: `select id,status from "Order" order by "createdAt" desc limit 5;`
   и `docker compose logs bot` — платёж остаётся в БД, начисляется вручную через
   админку (`/admin`, ±ГБ по telegram id).

## 4. Сквозная проверка учёта (главное)

На телефоне:

1. `/sub` в боте → «Импорт в Hiddify» → профиль появился, клиент показывает
   остаток из `subscription-userinfo`.
2. Скачать `https://speed.cloudflare.com/__down?bytes=1000000000` (1 ГБ).
3. Через ≤60 с: баланс уменьшился примерно на 1 ГБ (±2 %), `/balance` показывает
   расход, в БД появились `UsageEvent`, `NodeCounter` растёт.
4. Опустить баланс до нуля (или купить 1 ГБ и качать 1.1 ГБ): юзер пропадает из
   ноды (`xray api statsquery` больше не показывает email), state = `depleted`,
   бот прислал сообщение, новые соединения не устанавливаются.
5. Пополнить → `/sub` снова работает, state = `active`.

Если учёт расходится больше 2 % — смотреть `docker compose logs worker` и
`select sum(down) from "UsageEvent"`; воркер сам присылает алерт в `ALERT_CHAT_ID`
при расхождении с панелью (в режиме `panel`).

## 5. GitHub и деплой

```bash
git push -u origin main
```

- CI (`.github/workflows/ci.yml`): unit + typecheck + интеграционный тест с
  Postgres на каждый push.
- `publish-images.yml` собирает `ghcr.io/<owner>/gbvpn-api|web`.
- `deploy-node.yml` — workflow_dispatch: host ноды + `AGENT_TOKEN`; нужны
  секреты `NODE_SSH_USER`, `NODE_SSH_KEY`.

## Деньги: быстрая арифметика

Себестоимость у провайдера с включённым трафиком ≈ €0.01–0.03/ГБ на 1–3 ТБ.
Розница 0.05–0.10 $/ГБ даёт 3–5× маржи до комиссии Stars. Пересчитывать при
каждом переезде на нового провайдера: у некоторых тарифицируется исходящий
трафик сверх лимита.