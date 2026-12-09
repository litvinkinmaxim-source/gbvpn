/**
 * End-to-end metering test with a real Postgres and a fake node agent.
 *
 * Covers the money path: provision → credit → two collections → counter reset
 * → idempotent top-up → exhaustion disables → top-up re-enables.
 *
 * Run with a database:
 *   TEST_DATABASE_URL=postgresql://... pnpm test:integration
 * (CI does this in .github/workflows/ci.yml; the schema is pushed first.)
 */
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const traffic = new Map<string, { up: number; down: number }>();
const provisioned = new Map<string, { id: string; password: string }>();

let agent: Server;
let agentUrl = '';

// Imported after the environment is in place: env.ts reads process.env once.
let prisma: typeof import('../prisma.js').prisma;
let collectOnce: typeof import('../modules/usage/collector.js').collectOnce;
let ensureUser: typeof import('../modules/users/users.js').ensureUser;
let createOrder: typeof import('../modules/billing/orders.js').createOrder;
let creditOrder: typeof import('../modules/billing/orders.js').creditOrder;

const EMAIL = 'u1001';
const GB = 1_000_000_000n;

beforeAll(async () => {
  agent = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (req.method === 'GET' && url.pathname === '/stats') {
      json(200, {
        users: [...traffic.entries()].map(([email, t]) => ({ email, up: t.up, down: t.down })),
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/users') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body) as { email: string; id: string; password: string };
        provisioned.set(parsed.email, { id: parsed.id, password: parsed.password });
        json(200, { ok: true });
      });
      return;
    }
    const match = url.pathname.match(/^\/users\/([^/]+)$/);
    if (req.method === 'DELETE' && match) {
      provisioned.delete(decodeURIComponent(match[1]));
      traffic.delete(decodeURIComponent(match[1]));
      json(200, { ok: true });
      return;
    }
    json(404, { error: 'not found' });
  });
  await new Promise<void>((resolve) => agent.listen(0, '127.0.0.1', resolve));
  const address = agent.address();
  if (!address || typeof address === 'string') throw new Error('agent did not bind');
  agentUrl = `http://127.0.0.1:${address.port}`;

  process.env.DATABASE_URL =
    process.env.TEST_DATABASE_URL ?? 'postgresql://gbvpn:gbvpn@127.0.0.1:5432/gbvpn_test';
  process.env.NODES_JSON = JSON.stringify([{ id: 'node1', url: agentUrl }]);
  process.env.PROVISION_MODE = 'node-agent';
  process.env.INTERNAL_SHARED_SECRET = 'test_internal_secret_value_32chars';
  process.env.ADMIN_TOKEN = 'test_admin_token';
  process.env.AGENT_TOKEN = '';
  process.env.TELEGRAM_BOT_TOKEN = '';

  ({ prisma } = await import('../prisma.js'));
  ({ collectOnce } = await import('../modules/usage/collector.js'));
  ({ ensureUser } = await import('../modules/users/users.js'));
  ({ createOrder, creditOrder } = await import('../modules/billing/orders.js'));

  await prisma.$executeRawUnsafe(
    'TRUNCATE "UsageEvent","BalanceEntry","NodeCounter","NodeHealth","Payment","Order","Package","User" CASCADE',
  );
  await prisma.package.create({
    data: { code: 'test-1gb', title: '1 ГБ', gbBytes: GB, priceStars: 10 },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
  await new Promise<void>((resolve) => agent.close(() => resolve()));
});

async function balanceOf(userId: string): Promise<bigint> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return user.balanceBytes;
}

async function topUp(userId: string, chargeId: string): Promise<string> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const { order } = await createOrder({
    telegramId: user.telegramId,
    packageCode: 'test-1gb',
    provider: 'stars',
  });
  return creditOrder(order.id, 'stars', chargeId);
}

describe('metering and billing', () => {
  let userId = '';
  let vlessId = '';

  it('provisions a user on the node and starts with an empty balance', async () => {
    const created = await ensureUser(1001n, 'tester');
    userId = created.userId;
    expect(created.created).toBe(true);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.balanceBytes).toBe(0n);
    expect(user.state).toBe('active');
    vlessId = user.vlessId ?? '';
    expect(vlessId).toMatch(/^[0-9a-f-]{36}$/);

    const nodeUser = provisioned.get(EMAIL);
    expect(nodeUser?.id).toBe(vlessId);
    expect(nodeUser?.password).toBe(user.subToken);
  });

  it('credits a Stars payment once', async () => {
    expect(await topUp(userId, 'charge_1')).toBe('credited');
    expect(await balanceOf(userId)).toBe(GB);

    // The same provider charge must never be credited twice.
    const order = await prisma.order.findFirstOrThrow({ where: { userId, status: 'credited' } });
    expect(await creditOrder(order.id, 'stars', 'charge_1')).toBe('already');
    expect(await balanceOf(userId)).toBe(GB);

    const entries = await prisma.balanceEntry.findMany({ where: { userId } });
    expect(entries.filter((e) => e.reason === 'topup')).toHaveLength(1);
  });

  it('bills only downloaded bytes and writes one event per reading', async () => {
    await new Promise((r) => setTimeout(r, 5)); // distinct snapshot timestamp
    traffic.set(EMAIL, { up: 50_000_000, down: 300_000_000 });
    const result = await collectOnce();
    expect(result.ok).toBe(true);
    expect(result.downBytes).toBe(300_000_000n);
    expect(await balanceOf(userId)).toBe(GB - 300_000_000n);

    // The same counters twice: a second pass must not bill again.
    const second = await collectOnce();
    expect(second.downBytes).toBe(0n);
    expect(await prisma.usageEvent.count({ where: { userId } })).toBe(1);
    expect(await balanceOf(userId)).toBe(GB - 300_000_000n);
  });

  it('treats a reset counter as traffic since the reset', async () => {
    await new Promise((r) => setTimeout(r, 5)); // distinct snapshot timestamp
    traffic.set(EMAIL, { up: 60_000_000, down: 50_000_000 });
    const result = await collectOnce();
    expect(result.downBytes).toBe(50_000_000n);

    const resetEvents = await prisma.usageEvent.findMany({
      where: { userId, counterReset: true },
    });
    expect(resetEvents).toHaveLength(1);
    expect(await balanceOf(userId)).toBe(GB - 350_000_000n);
  });

  it('cuts the user off at zero and re-enables after a top-up', async () => {
    await new Promise((r) => setTimeout(r, 5));
    // Blow through the rest of the balance in one reading: 650 MB left, 700 MB read.
    traffic.set(EMAIL, { up: 0, down: 750_000_000 });
    await collectOnce();

    const depleted = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(depleted.state).toBe('depleted');
    expect(depleted.balanceBytes).toBeLessThanOrEqual(0n);
    // Removed from the node: existing sessions die, no new ones open.
    expect(provisioned.has(EMAIL)).toBe(false);

    expect(await topUp(userId, 'charge_2')).toBe('credited');
    const restored = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(restored.state).toBe('active');
    expect(restored.balanceBytes).toBeGreaterThan(0n);
    expect(provisioned.get(EMAIL)?.id).toBe(vlessId);
  });
});