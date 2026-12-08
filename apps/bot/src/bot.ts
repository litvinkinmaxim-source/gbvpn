/**
 * Telegram bot: the customer's front door.
 *
 * Deliberately bot-first for payments: Telegram Stars need no merchant account,
 * and a bot message reaches the customer even while their VPN is cut (which is
 * exactly when they must be able to top up).
 *
 * Deployment note: this build long-polls. For more than a few thousand users,
 * replace `bot.start()` with a webhook route (bot.api.setWebhook + a Fastify
 * POST route calling `bot.handleUpdate(body, 'x-telegram-bot-api-secret-token')`).
 */

import { Bot, Context, InlineKeyboard } from 'grammy';
import { api, type CabinetResponse } from './api-client.js';
import { formatBytes } from '@gbvpn/shared';

/** Telegram leaves `from` undefined only in inline/legacy updates; we require it. */
function from(ctx: Context): { id: number } {
  if (!ctx.from) throw new Error('update without from');
  return ctx.from;
}

export function createBot(token: string): Bot {
  const bot = new Bot(token);

  const mainKeyboard = () =>
    new InlineKeyboard()
      .text('💳 Купить ГБ', 'buy')
      .row()
      .text('📊 Баланс', 'balance')
      .row()
      .text('📱 Подключить', 'connect');

  const packagesKeyboard = (cab: CabinetResponse) => {
    const kb = new InlineKeyboard();
    for (const p of cab.packages) {
      kb.text(`${p.title} · ⭐ ${p.priceStars}`, `buy:${p.code}`).row();
    }
    return kb;
  };

  const importKeyboard = (subUrl: string) => {
    const url = encodeURIComponent(subUrl);
    return new InlineKeyboard()
      .url('Импорт в Hiddify', `hiddify://import/${url}`)
      .row()
      .url('Импорт в Streisand', `streisand://import/${url}`)
      .row()
      .url('Импорт в v2rayNG', `v2rayng://install-sub?url=${url}`);
  };

  const balanceText = (cab: CabinetResponse) =>
    [
      `Остаток: <b>${formatBytes(BigInt(cab.balanceBytes))}</b>`,
      `Скачано: ${formatBytes(BigInt(cab.usedBytes))} (списывается с баланса)`,
      `Загружено: ${formatBytes(BigInt(cab.uploadedBytes))} (не тарифицируется)`,
    ].join('\n');

  bot.command('start', async (ctx) => {
    const user = from(ctx);
    await api.ensureUser(String(user.id), ctx.from?.username ?? null);
    await ctx.reply(
      [
        'Привет! Это доступ в интернет с оплатой за гигабайты.',
        '',
        '/buy — купить трафик',
        '/balance — остаток',
        '/sub — подключение',
        '/help — помощь',
      ].join('\n'),
      { reply_markup: mainKeyboard() },
    );
  });

  bot.command('help', async (ctx) => {
    await ctx.reply(
      [
        '/buy — купить пакет трафика (Telegram Stars)',
        '/balance — остаток и расход',
        '/sub — ссылка и импорт в Hiddify / Streisand / v2rayNG',
        '',
        'Трафик списывается только за скачивание. Если баланс кончился, доступ',
        'выключится — пополните его, и включится снова.',
      ].join('\n'),
    );
  });

  bot.command('balance', async (ctx) => {
    try {
      const cab = await api.cabinet(String(from(ctx).id));
      await ctx.reply(balanceText(cab), { parse_mode: 'HTML' });
    } catch (err) {
      console.error(err);
      await ctx.reply('Не удалось получить баланс, попробуйте позже.');
    }
  });

  bot.command('buy', async (ctx) => {
    try {
      const cab = await api.cabinet(String(from(ctx).id));
      await ctx.reply('Выберите пакет:', { reply_markup: packagesKeyboard(cab) });
    } catch {
      await ctx.reply('Не удалось загрузить пакеты, попробуйте позже.');
    }
  });

  bot.command('sub', async (ctx) => {
    try {
      const cab = await api.cabinet(String(from(ctx).id));
      await ctx.reply(
        [
          `Ссылка подписки:\n<code>${cab.subUrl}</code>`,
          `Осталось: ${formatBytes(BigInt(cab.balanceBytes))}`,
          '',
          'Откройте в Hiddify (iOS/Android) или Streisand/v2rayNG — остаток видно в самом клиенте.',
        ].join('\n'),
        { parse_mode: 'HTML', reply_markup: importKeyboard(cab.subUrl) },
      );
    } catch {
      await ctx.reply('Не удалось получить ссылку, попробуйте позже.');
    }
  });

  bot.callbackQuery(/^buy$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const cab = await api.cabinet(String(from(ctx).id));
    await ctx.reply('Выберите пакет:', { reply_markup: packagesKeyboard(cab) });
  });

  /** Stars invoice link via the raw Bot API: createInvoiceLink(currency: XTR). */
  async function starsInvoiceLink(title: string, description: string, payload: string, amount: number) {
    const res = await fetch(`https://api.telegram.org/bot${token}/createInvoiceLink`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        description,
        payload,
        currency: 'XTR',
        prices: [{ label: title, amount }],
      }),
    });
    const data = (await res.json()) as { ok: boolean; result?: string; description?: string };
    if (!data.ok || !data.result) throw new Error(`createInvoiceLink: ${data.description ?? res.status}`);
    return data.result;
  }

  bot.callbackQuery(/^buy:(.+)$/, async (ctx) => {
    const packageCode = ctx.match[1];
    await ctx.answerCallbackQuery();
    try {
      const order = await api.createOrder(String(from(ctx).id), packageCode);
      const title = `Пакет ${packageCode.toUpperCase()}`;
      const link = await starsInvoiceLink(
        title,
        `${formatBytes(BigInt(order.creditedBytes))} скачивания`,
        order.invoicePayload,
        order.priceStars,
      );
      await ctx.reply(`⭐ ${order.priceStars} · ${formatBytes(BigInt(order.creditedBytes))}`, {
        reply_markup: new InlineKeyboard().url('Оплатить', link),
      });
    } catch (err) {
      console.error('createOrder failed', err);
      await ctx.reply('Не удалось создать счёт, попробуйте позже.');
    }
  });

  bot.callbackQuery(/^balance$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const cab = await api.cabinet(String(from(ctx).id));
    await ctx.reply(balanceText(cab), { parse_mode: 'HTML' });
  });

  bot.callbackQuery(/^connect$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const cab = await api.cabinet(String(from(ctx).id));
    await ctx.reply(
      `Ссылка подписки:\n<code>${cab.subUrl}</code>\n\nОсталось: ${formatBytes(BigInt(cab.balanceBytes))}`,
      { parse_mode: 'HTML', reply_markup: importKeyboard(cab.subUrl) },
    );
  });

  bot.on('pre_checkout_query', async (ctx) => {
    await ctx.answerPreCheckoutQuery(true);
  });

  bot.on('message:successful_payment', async (ctx) => {
    const payment = ctx.message.successful_payment;
    try {
      const result = await api.credit(payment.invoice_payload, payment.telegram_payment_charge_id);
      const cab = await api.cabinet(String(from(ctx).id));
      await ctx.reply(
        result.outcome === 'credited'
          ? `⭐ Оплата прошла. Остаток: ${formatBytes(BigInt(cab.balanceBytes))}\nПодключение: /sub`
          : 'Платёж уже был учтён ранее — спасибо!',
      );
    } catch (err) {
      console.error('failed to credit order', payment.invoice_payload, err);
      await ctx.reply(
        'Оплата получена, но начисление задержалось. Баланс появится в течение часа.',
      );
    }
  });

  bot.catch((err) => {
    console.error('bot error', err.error);
  });

  return bot;
}

export async function startBot(token: string): Promise<void> {
  const bot = createBot(token);
  await bot.start({
    onStart: (info) => console.log(`bot online: @${info.username}`),
    drop_pending_updates: true,
  });
}