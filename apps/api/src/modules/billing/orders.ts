/**
 * Orders and top-ups. Money rules:
 *   - a purchase is credited once, keyed by the provider's charge id;
 *   - grace debt is settled before new traffic is added (applyTopup);
 *   - after crediting the panel user is re-enabled and flags are cleared.
 */

import { prisma } from '../../prisma.js';
import { applyTopup } from '@gbvpn/shared';
import type { PaymentProvider } from '@prisma/client';
import { reactivateUser } from '../billing/quota.js';
import { notifyUser, messages } from '../../notify.js';

interface CreateOrderInput {
  telegramId: bigint;
  packageCode: string;
  provider: 'stars' | 'ton';
}

function bonusBytes(gbBytes: bigint, bonusPercent: number): bigint {
  return (gbBytes * BigInt(bonusPercent)) / 100n;
}

export async function createOrder(input: CreateOrderInput) {
  const pkg = await prisma.package.findUnique({ where: { code: input.packageCode } });
  if (!pkg || !pkg.active) throw new Error('package-not-found');

  const user = await prisma.user.findUnique({ where: { telegramId: input.telegramId } });
  if (!user) throw new Error('user-not-found');

  const order = await prisma.order.create({
    data: {
      userId: user.id,
      packageCode: pkg.code,
      provider: input.provider as PaymentProvider,
      amount: pkg.priceStars,
      currency: input.provider === 'stars' ? 'XTR' : 'USD',
      payload: undefined,
      idempotencyKey: `${input.telegramId}:${pkg.code}:${input.provider}:${Date.now()}`,
    },
  });
  return { order, pkg };
}

export function creditedBytesFor(pkg: { gbBytes: bigint; bonusPercent: number }): bigint {
  return pkg.gbBytes + bonusBytes(pkg.gbBytes, pkg.bonusPercent);
}

/** Idempotent credit. Returns 'credited' | 'already' | 'bad-state'. */
export async function creditOrder(
  orderId: string,
  provider: PaymentProvider,
  providerRef: string,
): Promise<'credited' | 'already' | 'bad-state'> {
  const outcome = await prisma.$transaction(async (tx) => {
    const existing = await tx.payment.findUnique({
      where: { provider_externalId: { provider, externalId: providerRef } },
    });
    if (existing) return 'already' as const;

    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { user: true },
    });
    if (!order || order.status === 'credited' || order.status === 'canceled') {
      return 'bad-state' as const;
    }
    const pkg = await prisma.package.findUnique({ where: { code: order.packageCode } });
    if (!pkg) return 'bad-state' as const;

    const credit = creditedBytesFor(pkg);
    const balanceAfter = applyTopup(order.user.balanceBytes, credit);

    await tx.user.update({
      where: { id: order.userId },
      data: {
        balanceBytes: balanceAfter,
        state: 'active',
        notifiedLow: false,
        notifiedCritical: false,
      },
    });
    await tx.balanceEntry.create({
      data: {
        userId: order.userId,
        deltaBytes: credit,
        reason: 'topup',
        refType: 'order',
        refId: order.id,
        balanceAfter,
      },
    });
    await tx.payment.create({
      data: { provider, externalId: providerRef, orderId: order.id, amount: order.amount },
    });
    await tx.order.update({
      where: { id: order.id },
      data: { status: 'credited', paidAt: new Date(), providerRef },
    });
    return 'credited' as const;
  });

  if (outcome === 'credited') {
    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return outcome;
    const pkg = await prisma.package.findUnique({ where: { code: order.packageCode } });
    const fresh = await prisma.user.findUnique({
      where: { id: order.userId },
      select: {
        id: true,
        telegramId: true,
        balanceBytes: true,
        panelUuid: true,
        panelUsername: true,
        vlessId: true,
        subToken: true,
      },
    });
    if (fresh) {
      await reactivateUser({
        id: fresh.id,
        panelUuid: fresh.panelUuid,
        panelUsername: fresh.panelUsername,
        vlessId: fresh.vlessId,
        subToken: fresh.subToken,
      });
      const credit = pkg ? creditedBytesFor(pkg) : 0n;
      await notifyUser(fresh.telegramId, messages.toppedUp(credit, fresh.balanceBytes));
    }
  }
  return outcome;
}