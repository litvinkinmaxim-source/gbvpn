/**
 * User provisioning. Every subscriber is:
 *   - a row here (money, token, telegram identity);
 *   - a VLESS identity on every node.
 *
 * panelUsername doubles as the per-node xray `email`; panelUuid (panel mode)
 * keeps the link to the panel's own user record.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { prisma } from '../../prisma.js';
import { config } from '../../env.js';
import { panel } from '../usage/panel.js';
import { addUserToNode } from '../usage/agent.js';

function newSubToken(): string {
  return randomBytes(32).toString('base64url');
}

async function provisionNodes(panelUsername: string, vlessId: string, subToken: string): Promise<void> {
  await Promise.all(
    config.nodes.map((node) =>
      addUserToNode(node.url, { email: panelUsername, id: vlessId, password: subToken }),
    ),
  );
}

export async function ensureUser(
  telegramId: bigint,
  username?: string | null,
): Promise<{ userId: string; created: boolean }> {
  const existing = await prisma.user.findUnique({ where: { telegramId } });
  if (existing) {
    if (username && username !== existing.username) {
      await prisma.user.update({ where: { id: existing.id }, data: { username } });
    }
    return { userId: existing.id, created: false };
  }

  const panelUsername = `u${telegramId}`;
  const subToken = newSubToken();
  const panelUuid =
    config.PROVISION_MODE === 'panel' ? (await panel.createUser(panelUsername)).uuid : null;
  const vlessId = randomUUID();

  if (config.PROVISION_MODE === 'node-agent') {
    await provisionNodes(panelUsername, vlessId, subToken);
  }

  const user = await prisma.user.create({
    data: {
      telegramId,
      username: username ?? null,
      subToken,
      panelUuid,
      vlessId,
      panelUsername,
    },
    select: { id: true },
  });
  return { userId: user.id, created: true };
}