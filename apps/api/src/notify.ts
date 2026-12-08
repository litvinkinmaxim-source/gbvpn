/**
 * Outgoing notifications. Everything leaves through Telegram, which stays
 * reachable for customers while their access is cut — that is deliberate:
 * depleted users must still be able to reach the bot to top up.
 */

interface SendResult {
  ok: boolean;
  error?: string;
}

async function callApi(method: string, body: unknown): Promise<SendResult> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not set' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as { ok: boolean; description?: string };
    if (!data.ok) return { ok: false, error: data.description };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function notifyUser(telegramId: bigint, text: string): Promise<SendResult> {
  return callApi('sendMessage', { chat_id: telegramId.toString(), text, parse_mode: 'HTML' });
}

export async function notifyAdmins(text: string): Promise<SendResult> {
  const chat = process.env.ALERT_CHAT_ID;
  if (!chat) return { ok: false, error: 'ALERT_CHAT_ID is not set' };
  return callApi('sendMessage', { chat_id: chat, text, parse_mode: 'HTML' });
}

export const messages = {
  balanceLow: (remainingBytes: bigint) =>
    `⚠️ Заканчивается трафик: осталось примерно ${(Number(remainingBytes) / 1e9).toFixed(2)} ГБ.\nПополнить: нажми /buy`,
  balanceCritical: (remainingBytes: bigint) =>
    `🔴 Трафик почти закончился: осталось ${(Number(remainingBytes) / 1e9).toFixed(2)} ГБ. Доступ будет отключён при нуле.`,
  depleted: () =>
    `🚫 Трафик закончился, доступ отключён.\nЧтобы продолжить, пополни баланс — /buy`,
  toppedUp: (bytes: bigint, totalBytes: bigint) =>
    `✅ Начислено ${(Number(bytes) / 1e9).toFixed(0)} ГБ. Остаток: ${(Number(totalBytes) / 1e9).toFixed(2)} ГБ.`,
};