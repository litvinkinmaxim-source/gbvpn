# GBVPN — доступ в интернет с оплатой за полученные гигабайты

VPN-сервис для телефона в условиях блокировок и троттлинга: пользователь платит
за скачанные ГБ, остаток видно прямо в клиенте, доступ отключается при нуле и
включается снова через бота.

Собрано по плану «Censorship-Resistant Pay-Per-GB VPN»: заготовка Remnawave
остаётся одним из двух режимов провижининга (по умолчанию — свои ноды), а
биллинг, подписка, боты и учёт трафика — свои.

```
    телефон (Hiddify / Streisand / v2rayNG)
      │   1 подписка: Reality(443) → WS+CDN → Hysteria2(UDP), клиент сам выбирает
      ▼
    ноды: Xray + node agent (GET /stats — счётчики по юзерам, up/down раздельно)
      ▼   раз в 30 с
    control plane (apps/api): collector → ledger → баланс → квоты → бот/кабинет
      ▼
    Postgres: users, orders, payments, usage_events (append-only), balance_entries
```

## Структура

| Путь | Что это |
| --- | --- |
| `packages/shared` | байт-математика, цены, форматы ссылок, схема биллинга (чистые функции + тесты) |
| `apps/api` | Fastify: `/sub`, `/internal/*` (бот), `/webhooks/ton`, `/admin/*`, воркер метering`а |
| `apps/bot` | Telegram-бот (grammY): баланс, покупка Stars, импорт подписки |
| `apps/web` | Next.js кабинет (мини-апп) и админка |
| `apps/gateway` | процесс превью-образа: кабинет + API на одном порту (`/health`, `/sub`, `/internal`, `/admin`, `/webhooks` → API, остальное → Next) |
| `infra/node` | `bootstrap.sh` (xray Reality [+WS за Caddy] [+Hysteria2 по UDP], агент, BBR, ufw) и `agent.js` (node22, без зависимостей) |
| `infra/panel` | compose Remnawave v3 (только для режима `PROVISION_MODE=panel`) |
| `docs/RUNBOOK.md` | пошаговый вывод в бой: нода → бот → Stars → сквозная проверка учёта |
| `.github/workflows` | CI (unit + integration), публикация образов в GHCR, деплой ноды по SSH |

## Быстрый старт

```bash
pnpm install                     # зависимости; prisma-клиент генерится отдельным шагом
cp .env.example .env             # заполнить секреты, NODES_JSON, PROFILES_JSON
pnpm prisma:generate             # нужен для api (apps/api/src импортирует @prisma/client)
docker compose up -d db          # Postgres для control plane
pnpm dbpush                      # или prisma migrate dev
pnpm seed                        # пакеты ГБ
pnpm dev:api & pnpm dev:worker & pnpm dev:bot & pnpm dev:web
```

 Нода:

```bash
# из локальной копии репозитория (bootstrap возьмёт agent.js рядом с собой):
scp infra/node/agent.js infra/node/bootstrap.sh root@vps:/root/
ssh root@vps 'cd /root && AGENT_TOKEN=$(openssl rand -hex 24) bash bootstrap.sh'
```

Если копии нет, а репозиторий приватный, `archive/.../main.zip` вернёт `Not
Found` (9 байт). Тогда либо скачать ZIP через браузер под своей учёткой, либо
тянуть через API с токеном (право Contents: Read):

```bash
curl -L -H "Authorization: Bearer $GITHUB_TOKEN" -o gbvpn.zip \
  https://api.github.com/repos/<owner>/<repo>/zipball/main
unzip -q gbvpn.zip && cd */infra/node
AGENT_TOKEN=$(openssl rand -hex 24) bash bootstrap.sh
```

Скрипт ставит Xray с VLESS-Reality и агент; публичный ключ и shortId печатает в
конец — их нужно вписать в `PROFILES_JSON` в `.env` (шаблон профилей —
`packages/shared/src/profiles.ts`).

## Как это работает

* **Учёт трафика выключен из панели.** Нода отдаёт раздельные счётчики up/down
  по каждому юзеру; биллинг списывает только download («полученные ГБ»).
  Дельта между снимками считается в `computeDelta`: счётчик, который уменьшился
  (рестарт ноды/сброс), трактуется как трафик с момента сброса.
* **Идемпотентность.** Запись события имеет уникальный ключ
  `(userId, nodeId, ts)` — повторный опрос или два воркера ничего не задвоят;
  плюс на весь проход берётся advisory-lock в Postgres.
* **Квоты.** Пороги (`LOW/CRITICAL_THRESHOLD_BYTES`) уведомляют один раз на
  переход; на нуле юзер удаляется с ноды, live-сессии рвутся, бот присылает
  сообщение. Перерасход внутри `GRACE_BYTES` остаётся долгом и гасится при
  следующей покупке (`applyTopup`), сверх grace'а — обрезается.
* **Подписка.** `GET /sub/:token` собирает `vless://`, `hysteria2://` из профилей
  и отдаёт клиенту заголовок `subscription-userinfo: download=…; total=…` из
  нашего баланса, поэтому остаток ГБ видно в Hiddify. Формат выбирается по
  User-Agent: Happ получает Xray JSON с профилем «Автовыбор», Clash — список
  URI, sing-box/Hiddify — sing-box JSON. Явно: `?format=singbox`, `?format=happ`,
  `?format=xray`. В заголовках — Happ split-routing (`routing` + `routing-enable`)
  и стандартные Happ-параметры; российские сервисы и LAN идут напрямую.
* **Оплата.** Telegram Stars (без юрлица) и крипта (`/webhooks/ton`,
  подпись проверяется, имена схемы сверять с документацией провайдера).
  Начисление идемпотентно по `provider_external_id`.
* **Два режима провижининга.** По умолчанию `node-agent`: своих нод и агента
  достаточно, панель не нужна. `PROVISION_MODE=panel` подключает Remnawave:
  `panel.ts` `listUsers/createUser/setUserActive/kickUser` печатает точные пути,
  но имена полей у панели меняются — при первом запуске свериться с её OpenAPI.

## Проверка

* `pnpm test` — unit на всем, где ошибаться нельзя: байт-математика, деления
  дельт и сбросы счётчиков, пороги, списание долга top-up'ом, формат ссылок и
  `subscription-userinfo`. Сейчас 36 тестов, все зелёные.
* **Интеграционный тест** (`pnpm test:integration`, в CI — с настоящим Postgres):
  фейковый агент, реальная БД, полный цикл «начисление → списание → сброс
  счётчика → идемпотентный повтор → обнуление с отключением → повторное
  пополнение» — `apps/api/src/__tests__/metering.itest.ts`.
* Образ `api` собирается с самопроверкой (шаги в `Dockerfile`): `pnpm test` →
  `pnpm typecheck` → импорт воркера и бота → `next build` кабинета → запуск
  шлюза (кабинет + API) и живой запрос `/health`. Если что-то из этого
  ломается, сборка падает, а не деплой.
* CI (`.github/workflows/ci.yml`) повторяет тесты и typecheck на Ubuntu/Node 22.
* Образы `api`/`web` публикуются в GHCR (`publish-images.yml`); нода ставится
  workflow `deploy-node.yml` (scp + ssh на bootstrap.sh).
* Прогон перед боем (нужны реальные VPS и бот): поднять ноду, купить пакет Stars
  в тест-режиме, скачать 1 ГБ туннелем, сверить баланс на ±2 % и отключение на
  нуле в течение минуты.

## Что осталось довести (известные зазоры)

1. На ноде один раз проверить вывод `xray api statsquery` (формат строки
   `user>>>email>>>traffic>>>down> 123`) и `xray api help adu`: агент перебирает
   три известные JSON-формы добавления пользователя и запоминает рабочую, но
   подтвердить это можно только на живой ноде. Путь `actions/kill-connections`
   панели — с её OpenAPI.
2. Подпись вебхука крипты: по умолчанию режим `crypto-pay` (HMAC-SHA256 с ключом
   SHA256(app token)); провайдера выбирать и сверять схему по его доке,
   включается флагом `CRYPTO_SIG_MODE`.
3. Hysteria2-нода и WS-инбаунд добавлены в bootstrap и агент, но на живой ноде
   не проверялись: сначала один Reality-профиль, остальное включать по мере
   блокировок.
4. Permissions/юрсхема (РКН, платёжный агент вне РФ) и хранение — в репо
   заложен минимум: без логов трафика, админка за токеном в памяти.