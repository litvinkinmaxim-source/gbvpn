/**
 * The ledger. One row per billed reading, an append-only balance trail, and a
 * unique key that makes a retried collection a no-op.
 */

import { prisma } from '../../prisma.js';

export interface EventInput {
  nodeId: string;
  ts: Date;
  up: bigint;
  down: bigint;
  counterReset: boolean;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === 'P2002'
  );
}

/** Charge one reading. Idempotent on (userId, nodeId, ts). */
export async function recordUsage(userId: string, event: EventInput): Promise<'ok' | 'duplicate'> {
  return prisma.$transaction(async (tx) => {
    try {
      await tx.usageEvent.create({
        data: {
          userId,
          nodeId: event.nodeId,
          ts: event.ts,
          up: event.up,
          down: event.down,
          counterReset: event.counterReset,
        },
      });
    } catch (err) {
      if (isUniqueViolation(err)) return 'duplicate';
      throw err;
    }

    const user = await tx.user.update({
      where: { id: userId },
      data: {
        balanceBytes: { decrement: event.down },
        usedBytes: { increment: event.down },
        uploadedBytes: { increment: event.up },
      },
      select: { balanceBytes: true },
    });

    await tx.balanceEntry.create({
      data: {
        userId,
        deltaBytes: -event.down,
        reason: 'usage',
        refType: 'usage',
        refId: event.nodeId,
        balanceAfter: user.balanceBytes,
      },
    });

    return 'ok';
  });
}