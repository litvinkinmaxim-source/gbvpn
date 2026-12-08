/**
 * Small typed client for the control-plane API. Everything server-to-server
 * goes through the shared internal token.
 */

const BASE = (process.env.API_BASE_URL ?? 'http://127.0.0.1:8080').replace(/\/+$/, '');
const TOKEN = process.env.INTERNAL_SHARED_SECRET ?? '';

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-internal-token': TOKEN,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`api ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

export interface CabinetResponse {
  telegramId: string;
  state: string;
  balanceBytes: string;
  usedBytes: string;
  uploadedBytes: string;
  subUrl: string;
  packages: { code: string; title: string; gbBytes: string; bonusPercent: number; priceStars: number }[];
  orders: {
    id: string;
    packageCode: string;
    provider: string;
    amount: number;
    status: string;
    createdAt: string;
  }[];
}

export const api = {
  ensureUser: (telegramId: string, username?: string | null) =>
    call<{ created: boolean; subUrl: string; state: string; balanceBytes: string }>(
      '/internal/users/ensure',
      { telegramId: Number(telegramId), username: username ?? null },
    ),

  cabinet: (telegramId: string) => call<CabinetResponse>('/internal/cabinet', { telegramId: Number(telegramId) }),

  createOrder: (telegramId: string, packageCode: string) =>
    call<{ orderId: string; priceStars: number; invoicePayload: string; creditedBytes: string }>(
      '/internal/orders',
      { telegramId: Number(telegramId), packageCode, provider: 'stars' },
    ),

  credit: (orderId: string, telegramPaymentChargeId: string) =>
    call<{ outcome: 'credited' | 'already' | 'bad-state' }>('/internal/payments/credit', {
      orderId,
      telegramPaymentChargeId,
      provider: 'stars',
    }),
};