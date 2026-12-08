import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';

/**
 * Verifies the Telegram Mini App initData signature (HMAC with key
 * "WebAppData" and the bot token), checks freshness, then asks the control
 * plane for the cabinet payload. The API base and the shared internal token
 * never reach the browser.
 */

const API_BASE = (process.env.API_BASE_URL ?? 'http://127.0.0.1:8080').replace(/\/+$/, '');
const INTERNAL_SHARED_SECRET = process.env.INTERNAL_SHARED_SECRET ?? '';

function verify(initData: string, botToken: string): { id: number } | null {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const pairs: string[] = [];
  for (const [key, value] of [...params.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    pairs.push(`${key}=${value}`);
  }
  const dataCheckString = pairs.join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const check = createHmac('sha256', secret).update(dataCheckString).digest('hex');
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(check, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  const authDate = Number(params.get('auth_date') ?? '0');
  if (!authDate || Date.now() / 1000 - authDate > 24 * 3600) return null;

  const user = params.get('user');
  if (!user) return null;
  const parsed = JSON.parse(user) as { id: number };
  return { id: parsed.id };
}

export async function POST(request: Request): Promise<NextResponse> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    return NextResponse.json({ error: 'bot-token-not-configured' }, { status: 503 });
  }
  const body = (await request.json()) as { initData?: string };
  if (!body.initData) {
    return NextResponse.json({ error: 'no-init-data' }, { status: 400 });
  }
  const user = verify(body.initData, botToken);
  if (!user) {
    return NextResponse.json({ error: 'bad-init-data' }, { status: 401 });
  }

  const upstream = await fetch(`${API_BASE}/internal/cabinet`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-internal-token': INTERNAL_SHARED_SECRET,
    },
    body: JSON.stringify({ telegramId: user.id }),
  });
  const payload = await upstream.text();
  return new NextResponse(payload, {
    status: upstream.status,
    headers: { 'Content-Type': 'application/json' },
  });
}