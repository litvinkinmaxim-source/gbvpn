/**
 * The metering loop. One pass:
 *   1. take a Postgres advisory lock so only one instance ever bills;
 *   2. read every node's per-user counters through its agent;
 *   3. turn cumulative counters into per-interval deltas (reset-aware);
 *   4. write each delta through the ledger in its own transaction;
 *   5. run the quota ladder for everyone touched.
 *
 * Precision guarantees live in the code we can test: computeDelta (counter
 * reset) and the (userId, nodeId, ts) unique key (retry safety).
 */

import { prisma } from '../../prisma.js';
import { config } from '../../env.js';
import { computeDelta } from '@gbvpn/shared';
import { recordUsage } from '../billing/ledger.js';
import { evaluateQuota } from '../billing/quota.js';
import { fetchAgentStats } from './agent.js';

const LOCK_ID = 920_001;

export interface CollectResult {
  ok: boolean;
  reason?: string;
  nodes: number;
  events: number;
  duplicates: number;
  skippedUsers: number;
  downBytes: bigint;
  upBytes: bigint;
}

export async function collectOnce(now = new Date()): Promise<CollectResult> {
  const result: CollectResult = {
    ok: true,
    nodes: 0,
    events: 0,
    duplicates: 0,
    skippedUsers: 0,
    downBytes: 0n,
    upBytes: 0n,
  };

  const lock = await prisma.$queryRaw<{ pg_try_advisory_lock: boolean }[]>`
    SELECT pg_try_advisory_lock(${LOCK_ID}) as "pg_try_advisory_lock"
  `;
  if (!lock[0]?.pg_try_advisory_lock) {
    return { ...result, ok: false, reason: 'locked: another collector is running' };
  }

  try {
    const users = await prisma.user.findMany({
      where: { OR: [{ panelUuid: { not: null } }, { panelUsername: { not: null } }] },
      select: { id: true, panelUuid: true, panelUsername: true },
    });
    const byEmail = new Map<string, string>();
    for (const u of users) {
      if (u.panelUuid) byEmail.set(u.panelUuid, u.id);
      if (u.panelUsername && config.PROVISION_MODE === 'node-agent') {
        byEmail.set(u.panelUsername, u.id);
      }
    }

    const ts = now;
    for (const node of config.nodes) {
      const started = Date.now();
      let stats;
      let ok = true;
      let note: string | undefined;
      try {
        stats = await fetchAgentStats(node.url);
      } catch (err) {
        ok = false;
        note = err instanceof Error ? err.message : String(err);
      }

      if (ok && stats) {
        for (const reading of stats.users) {
          const userId = byEmail.get(reading.email);
          if (!userId) {
            result.skippedUsers += 1; // provisioned in the panel but unknown here
            continue;
          }
          const counter = await prisma.nodeCounter.findUnique({
            where: { userId_nodeId: { userId, nodeId: node.id } },
          });
          const down = Math.max(0, Math.trunc(reading.down));
          const up = Math.max(0, Math.trunc(reading.up));
          const d = computeDelta(counter?.cumulativeDown ?? 0n, BigInt(down));
          const u = computeDelta(counter?.cumulativeUp ?? 0n, BigInt(up));

          await prisma.nodeCounter.upsert({
            where: { userId_nodeId: { userId, nodeId: node.id } },
            create: { userId, nodeId: node.id, cumulativeDown: BigInt(down), cumulativeUp: BigInt(up) },
            update: { cumulativeDown: BigInt(down), cumulativeUp: BigInt(up) },
          });

          if (d.delta === 0n && u.delta === 0n) continue;

          const outcome = await recordUsage(userId, {
            nodeId: node.id,
            ts,
            up: u.delta,
            down: d.delta,
            counterReset: d.reset || u.reset,
          });
          if (outcome === 'duplicate') {
            result.duplicates += 1;
            continue;
          }
          result.events += 1;
          result.downBytes += d.delta;
          result.upBytes += u.delta;
        }
      }

      result.nodes += 1;
      await prisma.nodeHealth.create({
        data: {
          nodeId: node.id,
          ok,
          userCount: ok && stats ? stats.users.length : null,
          latencyMs: Date.now() - started,
          note,
        },
      });
    }

    const usersTouched = await prisma.usageEvent.findMany({
      where: { ts },
      select: { userId: true },
      distinct: ['userId'],
    });
    for (const { userId } of usersTouched) {
      await evaluateQuota(userId);
    }
  } finally {
    await prisma.$queryRaw`SELECT pg_advisory_unlock(${LOCK_ID})`;
  }

  return result;
}