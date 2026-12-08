/**
 * Worker process: the metering interval, the hourly reconciliation against the
 * panel's own traffic counters, and alerting. Runs as a separate container
 * (docker-compose service `worker`) so a long pass can never block the API.
 */

import { config } from './env.js';
import { collectOnce } from './modules/usage/collector.js';
import { prisma } from './prisma.js';
import { notifyAdmins } from './notify.js';
import { panel } from './modules/usage/panel.js';

async function reconcile(): Promise<void> {
  const [ours, panelUsers] = await Promise.all([
    prisma.usageEvent.groupBy({ by: ['userId'], _sum: { down: true } }),
    panel.listUsers(),
  ]);
  const oursByUser = new Map(ours.map((g) => [g.userId, g._sum.down ?? 0n]));
  const users = await prisma.user.findMany({
    where: { panelUuid: { not: null } },
    select: { id: true, panelUuid: true, usedBytes: true, state: true },
  });
  const panelById = new Map(panelUsers.map((u) => [u.uuid, u]));

  const mismatches: string[] = [];
  for (const user of users) {
    const panelUser = panelById.get(user.panelUuid as string);
    if (!panelUser || panelUser.usedTrafficBytes === null) continue;
    // Our counter counts download only; the panel's aggregate is up+down, so
    // expect ours to be lower. Flag only our side falling behind the panel.
    const panelBytes = BigInt(Math.max(0, Math.trunc(panelUser.usedTrafficBytes)));
    const ourSum = oursByUser.get(user.id) ?? 0n;
    const drift = panelBytes - ourSum;
    if (drift > 20_000_000n) {
      mismatches.push(
        `${user.id.slice(0, 8)}: ours ${(Number(ourSum) / 1e9).toFixed(2)} GB / panel ${(Number(panelBytes) / 1e9).toFixed(2)} GB`,
      );
    }
    if (user.state !== 'depleted' && panelUser.status === 'DISABLED') {
      mismatches.push(`${user.id.slice(0, 8)}: panel says disabled, we say ${user.state}`);
    }
  }
  if (mismatches.length > 0) {
    await notifyAdmins(
      `⚠️ Metering drift (per-node collector may lag):\n${mismatches.slice(0, 20).join('\n')}`,
    );
  }
}

let running = false;

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const result = await collectOnce();
    if (!result.ok) {
      console.log('collector skipped:', result.reason);
    } else if (result.events > 0) {
      console.log(
        `collector: ${result.events} events, ` +
          `${(Number(result.downBytes) / 1e9).toFixed(3)} GB billed, ` +
          `${result.duplicates} duplicates`,
      );
    }
  } catch (err) {
    console.error('collector failed', err);
    await notifyAdmins(`collector error: ${String(err).slice(0, 500)}`).catch(() => {});
  } finally {
    running = false;
  }
}

async function main(): Promise<void> {
  await tick();
  setInterval(tick, config.POLL_INTERVAL_MS);
  setInterval(
    () =>
      reconcile().catch((err) => {
        console.error('reconcile failed', err);
      }),
    60 * 60 * 1000,
  );
  console.log(
    `worker started: poll ${config.POLL_INTERVAL_MS}ms, nodes ${config.nodes.length}`,
  );
}

const standalone = process.argv[1]?.includes('worker.ts');
if (standalone) {
  main().catch(async (err) => {
    console.error('worker failed to start', err);
    await notifyAdmins(`worker failed to start: ${String(err).slice(0, 500)}`).catch(() => {});
    process.exit(1);
  });
}

export { tick as collectTick, reconcile as reconcileNow };