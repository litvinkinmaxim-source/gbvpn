/**
 * Quota ladder: warn at the low and critical thresholds (once per crossing),
 * then disable the account when the balance reaches zero and kick its live
 * connections. Debt beyond the grace window is clamped so a lost device can not
 * run an unbounded bill.
 */

import { prisma } from '../../prisma.js';
import { config } from '../../env.js';
import { quotaActionFor } from '@gbvpn/shared';
import { notifyUser, messages } from '../../notify.js';
import { panel } from '../usage/panel.js';
import { disableUserOnNodes, addUserToNode } from '../usage/agent.js';

function log(error: unknown): void {
  console.error(error);
}

export async function evaluateQuota(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return;
  if (user.state === 'blocked') return;

  // Debt beyond the grace window is clamped once: the customer never owes an
  // unbounded bill, and the correction is written to the ledger explicitly.
  const overGrace = user.balanceBytes < -config.thresholds.grace;
  if (overGrace) {
    const clampTo = -config.thresholds.grace;
    const returned = user.balanceBytes - clampTo; // negative amount being given back
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { balanceBytes: clampTo } });
      await tx.balanceEntry.create({
        data: {
          userId,
          deltaBytes: -returned,
          reason: 'refund',
          refType: 'quota',
          refId: 'grace-clamp',
          balanceAfter: clampTo,
        },
      });
    });
    if (user.state === 'active') await disableUser(user);
    return;
  }

  // Already cut off: stay silent until a top-up reactivates the account.
  if (user.state === 'depleted') return;

  const { action, update } = quotaActionFor(user.balanceBytes, config.thresholds, {
    low: user.notifiedLow,
    critical: user.notifiedCritical,
  });

  // Map the shared flag names (low/critical) to the Prisma columns. Doing it
  // explicitly also keeps TS honest: a raw spread would pass unknown fields.
  const flags: { notifiedLow?: boolean; notifiedCritical?: boolean } = {};
  if (update.low !== undefined) flags.notifiedLow = update.low;
  if (update.critical !== undefined) flags.notifiedCritical = update.critical;
  if (Object.keys(flags).length > 0) {
    await prisma.user.update({ where: { id: userId }, data: flags });
  }

  switch (action) {
    case 'notify_low':
      await notifyUser(user.telegramId, messages.balanceLow(user.balanceBytes));
      break;
    case 'notify_critical':
      await notifyUser(user.telegramId, messages.balanceCritical(user.balanceBytes));
      break;
    case 'disable':
      await disableUser(user);
      break;
    case 'ok':
      break;
  }
}

async function disableUser(user: {
  id: string;
  telegramId: bigint;
  panelUuid: string | null;
  panelUsername: string | null;
  balanceBytes: bigint;
}): Promise<void> {
  await prisma.user.update({ where: { id: user.id }, data: { state: 'depleted' } });
  try {
    if (config.PROVISION_MODE === 'panel') {
      if (user.panelUuid) {
        await panel.setUserActive(user.panelUuid, false);
        await panel.kickUser(user.panelUuid);
      }
    } else if (user.panelUsername) {
      await disableUserOnNodes(user.panelUsername);
    }
  } catch (err) {
    log(err);
  }
  await notifyUser(user.telegramId, messages.depleted());
}

/** Re-enable after a top-up; also clears one-shot notification flags. */
export async function reactivateUser(user: {
  id: string;
  panelUuid: string | null;
  panelUsername: string | null;
  vlessId: string | null;
  subToken: string;
}): Promise<void> {
  await prisma.user.update({
    where: { id: user.id },
    data: { state: 'active', notifiedLow: false, notifiedCritical: false },
  });
  try {
    if (config.PROVISION_MODE === 'panel') {
      if (user.panelUuid) await panel.setUserActive(user.panelUuid, true);
    } else if (user.panelUsername && user.vlessId) {
      for (const node of config.nodes) {
        await addUserToNode(node.url, {
          email: user.panelUsername,
          id: user.vlessId,
          password: user.subToken,
        });
      }
    }
  } catch (err) {
    log(err);
  }
}