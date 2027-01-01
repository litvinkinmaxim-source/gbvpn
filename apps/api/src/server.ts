/**
 * HTTP surface.
 *
 * Public:
 *   GET  /health
 *   GET  /sub/:token                 subscription (v2ray base64 / sing-box json / Happ Xray json)
 * Bot <-> API (header x-internal-token):
 *   POST /internal/users/ensure      provision or fetch a user
 *   POST /internal/orders            create an order before sending the invoice
 *   POST /internal/payments/credit   a confirmed payment → credit bytes
 *   POST /internal/cabinet           balance + packages + subscription url
 * Payments:
 *   POST /webhooks/ton               crypto provider callback
 * Admin (bearer ADMIN_TOKEN):
 *   GET  /admin/users, GET /admin/stats, POST /admin/adjust
 */

import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from './env.js';
import { prisma } from './prisma.js';
import { ensureUser } from './modules/users/users.js';
import { createOrder, creditOrder, creditedBytesFor } from './modules/billing/orders.js';
import { ensureUserSchema, createOrderSchema, creditSchema, subFormatSchema } from '@gbvpn/shared';
import {
  detectSubscriptionFormat,
  subUrlFor,
  subscriptionBodyV2ray,
  subscriptionHappJson,
  subscriptionHeadersFor,
  subscriptionSingbox,
} from './modules/sub/sub.js';
import { collectOnce } from './modules/usage/collector.js';
import { notifyAdmins, notifyUser } from './notify.js';

const app = Fastify({ logger: true, bodyLimit: 1_000_000 });

// ── helpers ──────────────────────────────────────────────────────────────────

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function requireInternal(request: FastifyRequest, reply: FastifyReply, next: (err?: Error) => void) {
  const configured = config.INTERNAL_SHARED_SECRET;
  const token = request.headers['x-internal-token'];
  if (!configured || typeof token !== 'string' || !safeEqual(token, configured)) {
    reply.code(401).send({ error: 'unauthorized' });
    return;
  }
  next();
}

function requireAdmin(request: FastifyRequest, reply: FastifyReply, next: (err?: Error) => void) {
  const configured = config.ADMIN_TOKEN;
  const header = request.headers.authorization;
  if (!configured || typeof header !== 'string' || !safeEqual(header.replace(/^Bearer\s+/i, ''), configured)) {
    reply.code(401).send({ error: 'unauthorized' });
    return;
  }
  next();
}

function big(value: number | string): bigint {
  return BigInt(String(value));
}

// ── routes ──────────────────────────────────────────────────────────────────

app.get('/health', async () => ({ ok: true, ts: Date.now() }));

app.post<{ Body: unknown }>('/internal/users/ensure', { preHandler: requireInternal }, async (request, reply) => {
  const parsed = ensureUserSchema.parse(request.body);
  const { userId, created } = await ensureUser(big(parsed.telegramId), parsed.username ?? null);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  reply.send({
    created,
    userId,
    telegramId: user.telegramId.toString(),
    balanceBytes: user.balanceBytes.toString(),
    usedBytes: user.usedBytes.toString(),
    state: user.state,
    subUrl: subUrlFor(user.subToken),
  });
});

app.post<{ Body: unknown }>('/internal/orders', { preHandler: requireInternal }, async (request, reply) => {
  const parsed = createOrderSchema.parse(request.body);
  const { order, pkg } = await createOrder({
    telegramId: big(parsed.telegramId),
    packageCode: parsed.packageCode,
    provider: parsed.provider,
  });
  reply.send({
    orderId: order.id,
    packageCode: pkg.code,
    priceStars: pkg.priceStars,
    creditedBytes: creditedBytesFor(pkg).toString(),
    // The bot uses this payload in sendInvoice so the payment can be matched.
    invoicePayload: order.id,
  });
});

app.post<{ Body: unknown }>('/internal/payments/credit', { preHandler: requireInternal }, async (request, reply) => {
  const parsed = creditSchema.parse(request.body);
  const outcome = await creditOrder(
    parsed.orderId,
    parsed.provider,
    parsed.providerRef ?? parsed.telegramPaymentChargeId,
  );
  reply.send({ outcome });
});

app.post<{ Body: unknown }>('/internal/cabinet', { preHandler: requireInternal }, async (request, reply) => {
  const body = request.body as { telegramId: number };
  const telegramId = big(body.telegramId);
  const user = await prisma.user.findUnique({ where: { telegramId } });
  if (!user) {
    reply.code(404).send({ error: 'not-found' });
    return;
  }
  const packages = await prisma.package.findMany({ where: { active: true }, orderBy: { sort: 'asc' } });
  const orders = await prisma.order.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  reply.send({
    telegramId: user.telegramId.toString(),
    state: user.state,
    balanceBytes: user.balanceBytes.toString(),
    usedBytes: user.usedBytes.toString(),
    uploadedBytes: user.uploadedBytes.toString(),
    subUrl: subUrlFor(user.subToken),
    packages: packages.map((p) => ({
      code: p.code,
      title: p.title,
      gbBytes: p.gbBytes.toString(),
      bonusPercent: p.bonusPercent,
      priceStars: p.priceStars,
    })),
    orders: orders.map((o) => ({
      id: o.id,
      packageCode: o.packageCode,
      provider: o.provider,
      amount: o.amount,
      status: o.status,
      createdAt: o.createdAt.toISOString(),
    })),
  });
});

function verifyTonSignature(rawBody: string, headers: Record<string, unknown>): boolean {
  const secret = config.CRYPTO_PAY_WEBHOOK_SECRET;
  if (!secret) return false;
  const signature = headers['crypto-pay-api-signature'] ?? headers['crypto-pay-webhook-signature'];
  if (typeof signature !== 'string') return false;

  const token = config.CRYPTO_PAY_TOKEN ?? '';
  let digest: string;
  switch (config.CRYPTO_SIG_MODE) {
    case 'crypto-pay': {
      // Crypto Pay: HMAC-SHA256 of the raw body, key = SHA256(app token).
      const key = createHash('sha256').update(token).digest();
      digest = createHmac('sha256', key).update(rawBody).digest('hex');
      break;
    }
    case 'hmac':
      digest = createHmac('sha256', secret).update(rawBody).digest('hex');
      break;
    case 'signed':
      digest = createHash('sha256').update(rawBody + secret).digest('hex');
      break;
  }
  return safeEqual(signature, digest);
}

app.post<{ Body: unknown }>('/webhooks/ton', async (request, reply) => {
  if (!config.CRYPTO_PAY_TOKEN || !config.CRYPTO_PAY_WEBHOOK_SECRET) {
    reply.code(503).send({ error: 'crypto-payments-not-configured' });
    return;
  }
  const rawBody =
    (request as { rawBody?: string }).rawBody ??
    (typeof request.body === 'string' ? request.body : JSON.stringify(request.body));
  if (!verifyTonSignature(rawBody, request.headers as Record<string, unknown>)) {
    reply.code(401).send({ error: 'bad-signature' });
    return;
  }
  const body = (typeof request.body === 'string' ? JSON.parse(request.body) : request.body) as {
    invoice_id?: string;
    status?: string;
    payload?: string;
    amount?: string;
  };
  if (body.status !== 'paid' || !body.payload || !body.invoice_id) {
    reply.send({ ok: true }); // ack non-final updates
    return;
  }
  const outcome = await creditOrder(body.payload, 'ton', body.invoice_id);
  reply.send({ outcome });
});

app.get<{ Params: { token: string }; Querystring: { format?: string } }>(
  '/sub/:token',
  async (request, reply) => {
    const user = await prisma.user.findUnique({ where: { subToken: request.params.token } });
    if (!user || (!user.panelUuid && !user.vlessId)) {
      reply.code(404).send('subscription not found');
      return;
    }
    const vlessUuid = (user.panelUuid ?? user.vlessId) as string;
    const headers = subscriptionHeadersFor(user);
    for (const [k, v] of Object.entries(headers)) reply.header(k, v);
    reply.header('Access-Control-Allow-Origin', '*');

    const format = subFormatSchema.parse(
      request.query.format ||
        detectSubscriptionFormat(
          typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : undefined,
        ),
    );
    if (format === 'singbox') {
      reply.type('application/json').send(subscriptionSingbox(vlessUuid, user.subToken));
      return;
    }
    if (format === 'happ' || format === 'xray') {
      reply.type('application/json').send(subscriptionHappJson(vlessUuid, user.subToken));
      return;
    }
    // v2ray URI list: default clients, and Clash (Clash cannot parse sing-box JSON).
    reply.type('text/plain').send(subscriptionBodyV2ray(vlessUuid, user.subToken));
  },
);

app.get('/admin/users', { preHandler: requireAdmin }, async (request) => {
  const page = Number((request.query as { page?: string }).page ?? '1');
  const users = await prisma.user.findMany({
    orderBy: { createdAt: 'desc' },
    take: 50,
    skip: (page - 1) * 50,
  });
  return {
    page,
    users: users.map((u) => ({
      id: u.id,
      telegramId: u.telegramId.toString(),
      state: u.state,
      balanceBytes: u.balanceBytes.toString(),
      usedBytes: u.usedBytes.toString(),
    })),
  };
});

const adjustSchema = z.object({
  telegramId: z.number().int().positive(),
  deltaBytes: z.string(),
  reason: z.string().min(1),
});

app.post<{ Body: unknown }>('/admin/adjust', { preHandler: requireAdmin }, async (request, reply) => {
  const parsed = adjustSchema.parse(request.body);
  const delta = big(parsed.deltaBytes);
  const user = await prisma.user.findUnique({ where: { telegramId: parsed.telegramId } });
  if (!user) {
    reply.code(404).send({ error: 'user-not-found' });
    return;
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { balanceBytes: user.balanceBytes + delta },
  });
  await prisma.balanceEntry.create({
    data: {
      userId: user.id,
      deltaBytes: delta,
      reason: 'admin',
      refType: 'admin',
      refId: parsed.reason,
      balanceAfter: user.balanceBytes + delta,
    },
  });
  await notifyUser(
    user.telegramId,
    `ℹ️ Баланс изменён администратором: ${delta > 0n ? '+' : ''}${(Number(delta) / 1e9).toFixed(2)} ГБ`,
  );
  reply.send({ ok: true, balanceBytes: (user.balanceBytes + delta).toString() });
});

app.get('/admin/stats', { preHandler: requireAdmin }, async () => {
  const [users, depleted, events, down] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { state: 'depleted' } }),
    prisma.usageEvent.count(),
    prisma.usageEvent.aggregate({ _sum: { down: true } }),
  ]);
  return {
    users,
    depleted,
    events,
    downBytes: String(down._sum.down ?? 0n),
  };
});

// Manual trigger for a metering pass (ops / smoke test).
app.post('/admin/collect', { preHandler: requireAdmin }, async () => collectOnce());

export async function startApiServer() {
  await app.listen({ host: '0.0.0.0', port: config.PORT });
  return app;
}

// ── entrypoint ───────────────────────────────────────────────────────────────

const standalone = process.argv[1]?.includes('server.ts');
if (standalone) {
  startApiServer()
    .then(() => console.log(`api listening on ${config.PORT}`))
    .catch(async (err) => {
      console.error('api failed to start', err);
      await notifyAdmins(`api failed to start: ${String(err).slice(0, 500)}`).catch(() => {});
      process.exit(1);
    });
}

export { app };